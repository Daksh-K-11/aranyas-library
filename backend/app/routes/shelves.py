import secrets
from datetime import datetime, timezone
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from pymongo.errors import DuplicateKeyError
from slugify import slugify

from app.auth.deps import get_current_user
from app.db.mongodb import shelf_books_collection, shelves_collection
from app.models.shelf import AccessAdd, ShelfBooksChange, ShelfCreate, ShelfUpdate
from app.models.user_books import ReadStatus
from app.services.access import resolve_invitee, serialize_access, visibility_fields, visibility_of
from app.services.listing import PRIVATE_PROJECTION, build_listing_pipeline, run_listing, serialize_private, user_book_match
from app.services.shelf_ops import (
    get_owned_shelf,
    owned_copies,
    owned_user_book_ids,
    place_books,
    place_copies,
    shelf_counts,
    shelf_user_books_stages,
)

router = APIRouter(prefix="/shelves", tags=["Shelves"])

MAX_SHELVES_PER_USER = 200
SORT_PATTERN = "^(added_at|updated_at|created_at|rating|title|author|published_year)$"


def _now():
    return datetime.now(timezone.utc)


def make_slug(name: str, fallback: str = "shelf") -> str:
    base = slugify(name, max_length=40, word_boundary=True) or fallback
    # ~48 bits of randomness: slugs can't be guessed or enumerated.
    return f"{base}-{secrets.token_urlsafe(6).replace('_', 'x').replace('-', 'y').lower()}"


def serialize_shelf(shelf: dict, counts: Optional[dict] = None) -> dict:
    """Owner's view of a shelf (includes who it is shared with)."""
    counts = counts or {}
    visibility = visibility_of(shelf)
    return {
        "id": str(shelf["_id"]),
        "name": shelf["name"],
        "visibility": visibility,
        "is_public": visibility == "public",
        "access": serialize_access(shelf),
        "is_default": bool(shelf.get("is_default")),
        "slug": shelf["slug"],
        "book_count": counts.get("books", 0),
        "copy_count": counts.get("copies", 0),
        "created_at": shelf.get("created_at"),
        "updated_at": shelf.get("updated_at"),
    }


def shelf_response(shelf_doc: dict, message: str, counts: Optional[dict] = None) -> dict:
    s = serialize_shelf(shelf_doc, counts)
    # "library" is the old name, kept for clients from before the rename.
    return {"message": message, "shelf": s, "library": s, "slug": s["slug"]}


async def _counts_for(shelf_doc: dict) -> dict:
    return (await shelf_counts([shelf_doc["_id"]])).get(shelf_doc["_id"], {})


async def create_shelf_for(user_id: str, data: ShelfCreate) -> dict:
    if await shelves_collection.count_documents({"user_id": user_id}) >= MAX_SHELVES_PER_USER:
        raise HTTPException(400, f"You can have at most {MAX_SHELVES_PER_USER} shelves")
    now = _now()
    doc = {
        "user_id": user_id,
        "name": data.name,
        **visibility_fields(data.resolved_visibility() or "private"),
        "access": [],
        "is_default": False,
        "created_at": now,
        "updated_at": now,
    }
    for _ in range(5):
        doc["slug"] = make_slug(doc["name"])
        try:
            res = await shelves_collection.insert_one(doc)
            doc["_id"] = res.inserted_id
            return doc
        except DuplicateKeyError:
            doc.pop("_id", None)
    raise HTTPException(500, "Could not create the shelf, please retry")


@router.post("", status_code=201)
async def create_shelf(data: ShelfCreate, user_id: str = Depends(get_current_user)):
    shelf = await create_shelf_for(user_id, data)
    return shelf_response(shelf, "Shelf created")


@router.get("")
async def list_shelves(user_id: str = Depends(get_current_user)):
    shelves = [s async for s in shelves_collection.find({"user_id": user_id}).sort("created_at", 1)]
    counts = await shelf_counts([s["_id"] for s in shelves])
    return [serialize_shelf(s, counts.get(s["_id"])) for s in shelves]


@router.patch("/{shelf_id}")
async def edit_shelf(shelf_id: str, data: ShelfUpdate, user_id: str = Depends(get_current_user)):
    shelf = await get_owned_shelf(shelf_id, user_id)
    if shelf.get("is_default"):
        raise HTTPException(400, "The default shelf cannot be edited")
    updates = {}
    if data.name is not None:
        updates["name"] = data.name
    visibility = data.resolved_visibility()
    if visibility is not None:
        updates.update(visibility_fields(visibility))
    if not updates:
        raise HTTPException(400, "No fields to update")
    # The slug is intentionally NOT changed on rename so shared links keep working.
    updates["updated_at"] = _now()
    await shelves_collection.update_one({"_id": shelf["_id"]}, {"$set": updates})
    shelf.update(updates)
    return shelf_response(shelf, "Shelf updated", await _counts_for(shelf))


@router.post("/{shelf_id}/regenerate-link")
async def regenerate_link(shelf_id: str, user_id: str = Depends(get_current_user)):
    """Revoke the current public URL by issuing a new slug."""
    shelf = await get_owned_shelf(shelf_id, user_id)
    for _ in range(5):
        slug = make_slug(shelf["name"])
        try:
            await shelves_collection.update_one({"_id": shelf["_id"]}, {"$set": {"slug": slug, "updated_at": _now()}})
            break
        except DuplicateKeyError:
            continue
    else:
        raise HTTPException(500, "Could not regenerate the link, please retry")
    shelf["slug"] = slug
    return shelf_response(shelf, "Link regenerated", await _counts_for(shelf))


@router.post("/{shelf_id}/access", status_code=201)
async def add_shelf_access(shelf_id: str, data: AccessAdd, user_id: str = Depends(get_current_user)):
    """Let another account (by email) open this shelf when it is restricted."""
    shelf = await get_owned_shelf(shelf_id, user_id)
    entry = await resolve_invitee(data.email, user_id, shelf.get("access") or [])
    res = await shelves_collection.update_one(
        {"_id": shelf["_id"], "access.user_id": {"$ne": entry["user_id"]}},
        {"$push": {"access": entry}, "$set": {"updated_at": _now()}},
    )
    if not res.modified_count:
        raise HTTPException(409, "That account already has access.")
    shelf = await get_owned_shelf(shelf_id, user_id)
    return shelf_response(shelf, f"{entry['email']} can now open this shelf", await _counts_for(shelf))


@router.delete("/{shelf_id}/access/{member_id}")
async def remove_shelf_access(shelf_id: str, member_id: str, user_id: str = Depends(get_current_user)):
    shelf = await get_owned_shelf(shelf_id, user_id)
    await shelves_collection.update_one(
        {"_id": shelf["_id"]}, {"$pull": {"access": {"user_id": member_id}}, "$set": {"updated_at": _now()}}
    )
    shelf = await get_owned_shelf(shelf_id, user_id)
    return shelf_response(shelf, "Access removed", await _counts_for(shelf))


@router.delete("/{shelf_id}")
async def delete_shelf(shelf_id: str, user_id: str = Depends(get_current_user)):
    shelf = await get_owned_shelf(shelf_id, user_id)
    if shelf.get("is_default"):
        raise HTTPException(400, "The default shelf cannot be deleted")
    await shelf_books_collection.delete_many({"shelf_id": shelf["_id"]})
    await shelves_collection.delete_one({"_id": shelf["_id"], "user_id": user_id})
    return {"message": "Shelf deleted"}


# ----------------------------------------------------------- books on a shelf
async def list_shelf_books(
    shelf: dict,
    user_id: str,
    *,
    q=None,
    genre=None,
    read_status=None,
    min_rating=None,
    page=1,
    page_size=24,
    sort="added_at",
    order="desc",
) -> dict:
    match = user_book_match(q=q, genre=genre, read_status=read_status, min_rating=min_rating)
    pipeline = shelf_user_books_stages(shelf["_id"], user_id, match) + build_listing_pipeline(
        sort=sort, order=order, page=page, page_size=page_size, project=PRIVATE_PROJECTION
    )
    result = await run_listing(shelf_books_collection, pipeline, page, page_size, serialize_private)
    info = {
        "id": str(shelf["_id"]),
        "name": shelf["name"],
        "visibility": visibility_of(shelf),
        "is_public": visibility_of(shelf) == "public",
        "is_default": shelf.get("is_default", False),
        "slug": shelf["slug"],
    }
    result["shelf"] = info
    result["library"] = info  # old name
    return result


@router.get("/{shelf_id}/books")
async def view_shelf_books(
    shelf_id: str,
    user_id: str = Depends(get_current_user),
    q: Optional[str] = Query(None, max_length=200),
    genre: Optional[str] = Query(None, max_length=40),
    read_status: Optional[ReadStatus] = None,
    min_rating: Optional[float] = Query(None, ge=0, le=5),
    page: int = Query(1, ge=1, le=10000),
    page_size: int = Query(24, ge=1, le=60),
    sort: str = Query("added_at", pattern=SORT_PATTERN),
    order: str = Query("desc", pattern="^(asc|desc)$"),
):
    shelf = await get_owned_shelf(shelf_id, user_id)
    return await list_shelf_books(
        shelf, user_id, q=q, genre=genre, read_status=read_status, min_rating=min_rating,
        page=page, page_size=page_size, sort=sort, order=order,
    )


@router.post("/{shelf_id}/books", status_code=201)
async def add_to_shelf(shelf_id: str, data: ShelfBooksChange, user_id: str = Depends(get_current_user)):
    shelf = await get_owned_shelf(shelf_id, user_id)
    added = 0
    if data.copy_ids:
        added += await place_copies([shelf["_id"]], await owned_copies(user_id, data.copy_ids))
    if data.user_book_ids:
        ids = await owned_user_book_ids(user_id, data.user_book_ids)
        if not ids:
            raise HTTPException(404, "No matching books")
        added += await place_books([shelf["_id"]], ids)
    return {"message": "Added to shelf", "added": added}


@router.delete("/{shelf_id}/books")
async def remove_from_shelf(shelf_id: str, data: ShelfBooksChange, user_id: str = Depends(get_current_user)):
    shelf = await get_owned_shelf(shelf_id, user_id)
    removed = 0
    if data.copy_ids:
        pairs = await owned_copies(user_id, data.copy_ids)
        res = await shelf_books_collection.delete_many(
            {"shelf_id": shelf["_id"], "copy_id": {"$in": [c for _, c in pairs]}}
        )
        removed += res.deleted_count
    if data.user_book_ids:
        ids = await owned_user_book_ids(user_id, data.user_book_ids)
        res = await shelf_books_collection.delete_many({"shelf_id": shelf["_id"], "user_book_id": {"$in": ids}})
        removed += res.deleted_count
    return {"message": "Removed from shelf", "removed": removed}
