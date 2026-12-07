from datetime import datetime, timezone
from typing import Any, Dict, List, Optional

from bson import ObjectId
from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, Request, UploadFile
from pydantic import Field, ValidationError
from pymongo.errors import DuplicateKeyError

from app.auth.deps import get_current_user
from app.core.ratelimit import limiter
from app.db.mongodb import books_collection, shelf_books_collection, user_books_collection
from app.models.common import AuthorList, CategoryList, OptText
from app.models.user_books import (
    MAX_COPIES,
    CopyCreate,
    CopyFields,
    CopyShelves,
    LegacyUserBookCreate,
    ReadStatus,
    UserBookCreate,
    UserBookFields,
    UserBookUpdate,
    UserBooksDelete,
    _ShelfIds,
)
from app.services.catalog import find_catalog_book, strip_nones, visible_filter
from app.services.images import delete_cover, store_cover
from app.services.listing import (
    OVERRIDABLE_FIELDS,
    PRIVATE_PROJECTION,
    build_listing_pipeline,
    run_listing,
    serialize_private,
    user_book_match,
)
from app.services.shelf_ops import new_copy, owned_shelf_ids, owned_user_book_ids, place_books, place_copies
from app.utils.ids import parse_oid
from app.utils.isbn import InvalidISBN, parse_isbn
from app.utils.search import build_search_blob, merged_book
from app.utils.text import clean_str

router = APIRouter(prefix="/books", tags=["Books"])

SORT_PATTERN = "^(updated_at|created_at|rating|title|author|published_year)$"


def _now():
    return datetime.now(timezone.utc)


# ------------------------------------------------------------------ helpers
async def _create_user_book(
    user_id: str,
    book: Dict[str, Any],
    fields: UserBookFields,
    overrides: Optional[Dict[str, Any]] = None,
    copy_info: Optional[CopyFields] = None,
) -> Dict[str, Any]:
    """Add a book to the user's collection with its first copy.
    Returns {user_book_id, created}; created is False if they already had it."""
    existing = await user_books_collection.find_one({"user_id": user_id, "book_id": book["_id"]}, {"_id": 1})
    if existing:
        return {"user_book_id": existing["_id"], "created": False}

    now = _now()
    data = fields.model_dump(include={"genres", "tags", "personal_notes", "rating", "read_status"})
    doc = {
        **data,
        "user_id": user_id,
        "book_id": book["_id"],
        "copies": [new_copy(copy_info.model_dump() if copy_info else None, now)],
        "created_at": now,
        "updated_at": now,
    }
    if overrides:
        doc["overrides"] = overrides
    doc["search_blob"] = build_search_blob(merged_book(book, overrides), data)
    try:
        res = await user_books_collection.insert_one(doc)
    except DuplicateKeyError:
        existing = await user_books_collection.find_one({"user_id": user_id, "book_id": book["_id"]}, {"_id": 1})
        return {"user_book_id": existing["_id"], "created": False}
    return {"user_book_id": res.inserted_id, "created": True, "copy_id": doc["copies"][0]["_id"]}


async def _push_copy(user_id: str, user_book_id: ObjectId, copy_info: Optional[CopyFields]) -> ObjectId:
    copy = new_copy(copy_info.model_dump() if copy_info else None)
    res = await user_books_collection.update_one(
        {"_id": user_book_id, "user_id": user_id, f"copies.{MAX_COPIES - 1}": {"$exists": False}},
        {"$push": {"copies": copy}, "$currentDate": {"updated_at": True}},
    )
    if not res.matched_count:
        raise HTTPException(400, f"A book can have at most {MAX_COPIES} copies")
    return copy["_id"]


async def _get_user_book_full(user_id: str, user_book_id: ObjectId) -> Dict[str, Any]:
    pipeline = [{"$match": {"_id": user_book_id, "user_id": user_id}}] + build_listing_pipeline(
        sort="updated_at", order="desc", page=1, page_size=1, project=PRIVATE_PROJECTION
    )
    result = await run_listing(user_books_collection, pipeline, 1, 1, serialize_private)
    if not result["items"]:
        raise HTTPException(404, "Book not found")
    item = result["items"][0]
    # Which shelves each copy is on.
    placed: Dict[str, List[str]] = {}
    async for row in shelf_books_collection.find({"user_book_id": user_book_id}, {"copy_id": 1, "shelf_id": 1}):
        placed.setdefault(str(row.get("copy_id")), []).append(str(row["shelf_id"]))
    for c in item["copies"]:
        c["shelf_ids"] = placed.get(c["id"], [])
    item["shelf_ids"] = sorted({s for ids in placed.values() for s in ids})
    return item


async def _finish_add(
    user_id: str,
    book: Dict,
    fields: UserBookFields,
    shelf_ids: List[str],
    overrides=None,
    add_copy: bool = False,
    copy_info: Optional[CopyFields] = None,
):
    shelves = await owned_shelf_ids(user_id, shelf_ids)
    res = await _create_user_book(user_id, book, fields, overrides, copy_info)
    ub_id = res["user_book_id"]
    copy_added = False
    if res["created"]:
        added = await place_copies(shelves, [(ub_id, res["copy_id"])])
    elif add_copy:
        copy_id = await _push_copy(user_id, ub_id, copy_info)
        copy_added = True
        added = await place_copies(shelves, [(ub_id, copy_id)])
    else:
        added = await place_books(shelves, [ub_id])
    item = await _get_user_book_full(user_id, ub_id)
    if res["created"]:
        message = "Book added"
    elif copy_added:
        message = f"Added another copy (you now have {item['copy_count']})"
    else:
        message = "Book is already in your collection"
    return {
        "message": message,
        "created": res["created"],
        "copy_added": copy_added,
        "added_to_shelves": added,
        "added_to_libraries": added,  # old name
        "item": item,
    }


# ------------------------------------------------------------------ add
@router.post("", status_code=201)
async def add_book(data: UserBookCreate, user_id: str = Depends(get_current_user)):
    book = await books_collection.find_one({"_id": parse_oid(data.book_id, "book id"), **visible_filter(user_id)})
    if not book:
        raise HTTPException(404, "Book not found. Look it up first.")
    return await _finish_add(user_id, book, data, data.shelf_ids, add_copy=data.add_copy, copy_info=data.copy_info)


class ManualBookIn(UserBookFields, _ShelfIds):
    title: str = Field(min_length=1, max_length=300)
    subtitle: OptText(300) = None
    authors: AuthorList = []
    isbn: Optional[str] = Field(default=None, max_length=20)
    publisher: OptText(200) = None
    published_year: Optional[int] = Field(default=None, ge=0, le=2100)
    description: OptText(8000) = None
    categories: CategoryList = []
    cover_url: Optional[str] = Field(default=None, max_length=1000)
    copy_info: Optional[CopyFields] = None


@router.post("/manual", status_code=201)
@limiter.limit("20/minute;300/day")
async def add_manual_book(
    request: Request,
    data: str = Form(..., max_length=40000, description="JSON encoded ManualBookIn"),
    cover: Optional[UploadFile] = File(None),
    user_id: str = Depends(get_current_user),
):
    """Add a book typed in by hand. Hand-entered details never become shared
    catalogue data: the book is private to this user, or, when the catalogue
    already knows the ISBN, the user's values are kept as their own edits."""
    try:
        payload = ManualBookIn.model_validate_json(data)
    except ValidationError as e:
        raise HTTPException(422, e.errors(include_url=False, include_context=False, include_input=False))

    title = clean_str(payload.title, 300)
    if not title:
        raise HTTPException(422, "Title is required")

    isbn_13 = isbn_10 = None
    if payload.isbn and payload.isbn.strip():
        try:
            isbn_13, isbn_10 = parse_isbn(payload.isbn)
        except InvalidISBN as e:
            raise HTTPException(400, f"{e}. Leave the ISBN empty if the book doesn't have one.")

    shelves = await owned_shelf_ids(user_id, payload.shelf_ids)  # validate before storing anything

    cover_url = None
    if payload.cover_url and payload.cover_url.startswith("https://"):
        cover_url = payload.cover_url
    if cover is not None and cover.filename:
        cover_url = await store_cover(cover, user_id)

    book_fields = strip_nones(
        {
            "title": title,
            "subtitle": payload.subtitle,
            "authors": payload.authors,
            "publisher": payload.publisher,
            "published_year": payload.published_year,
            "description": payload.description,
            "categories": payload.categories,
            "cover_url": cover_url,
        }
    )

    existing = await find_catalog_book(isbn_13, isbn_10, user_id) if isbn_13 else None
    if existing:
        owned = await user_books_collection.find_one({"user_id": user_id, "book_id": existing["_id"]}, {"_id": 1})
        if owned:
            # Already in the collection: this is another physical copy. Their
            # existing entry (and its edits) stays as it is.
            if cover_url and cover_url.startswith("/covers/"):
                await delete_cover(cover_url)
            return await _finish_add(
                user_id, existing, payload, [str(s) for s in shelves], add_copy=True, copy_info=payload.copy_info
            )
        if existing.get("owner_user_id") == user_id:
            overrides = None
            book = existing
        else:
            # Shared catalogue book: the user's typed values become their own
            # overrides. The shared record is never modified.
            overrides = {k: v for k, v in book_fields.items() if existing.get(k) != v} or None
            book = existing
    else:
        now = _now()
        book = {**book_fields, "source": "manual", "owner_user_id": user_id, "created_at": now, "updated_at": now}
        if isbn_13:
            book["isbn_13"] = isbn_13
            if isbn_10:
                book["isbn_10"] = isbn_10
        res = await books_collection.insert_one(book)
        book["_id"] = res.inserted_id
        overrides = None

    return await _finish_add(
        user_id, book, payload, [str(s) for s in shelves], overrides, copy_info=payload.copy_info
    )


@router.post("/{isbn}", status_code=201, include_in_schema=False)
async def add_book_by_isbn_legacy(isbn: str, data: LegacyUserBookCreate, user_id: str = Depends(get_current_user)):
    """Kept for old clients. Prefer POST /books with a book_id."""
    try:
        isbn_13, isbn_10 = parse_isbn(isbn)
    except InvalidISBN as e:
        raise HTTPException(400, str(e))
    book = await find_catalog_book(isbn_13, isbn_10, user_id)
    if not book:
        raise HTTPException(404, "Book not found. Look up the ISBN first.")
    return await _finish_add(user_id, book, data, data.shelf_ids)


# ------------------------------------------------------------------ list
@router.get("")
async def list_user_books(
    user_id: str = Depends(get_current_user),
    q: Optional[str] = Query(None, max_length=200),
    genre: Optional[str] = Query(None, max_length=40),
    read_status: Optional[ReadStatus] = None,
    min_rating: Optional[float] = Query(None, ge=0, le=5),
    page: int = Query(1, ge=1, le=10000),
    page_size: int = Query(24, ge=1, le=60),
    sort: str = Query("updated_at", pattern=SORT_PATTERN),
    order: str = Query("desc", pattern="^(asc|desc)$"),
):
    match = {"user_id": user_id, **user_book_match(q=q, genre=genre, read_status=read_status, min_rating=min_rating)}
    pipeline = [{"$match": match}] + build_listing_pipeline(
        sort=sort, order=order, page=page, page_size=page_size, project=PRIVATE_PROJECTION
    )
    return await run_listing(user_books_collection, pipeline, page, page_size, serialize_private)


@router.get("/facets")
async def book_facets(user_id: str = Depends(get_current_user)):
    genres = await user_books_collection.distinct("genres", {"user_id": user_id})
    tags = await user_books_collection.distinct("tags", {"user_id": user_id})
    return {
        "genres": sorted((g for g in genres if isinstance(g, str)), key=str.casefold),
        "tags": sorted((t for t in tags if isinstance(t, str)), key=str.casefold),
    }


@router.get("/{user_book_id}")
async def get_user_book(user_book_id: str, user_id: str = Depends(get_current_user)):
    return await _get_user_book_full(user_id, parse_oid(user_book_id, "book id"))


# ------------------------------------------------------------------ copies
@router.post("/{user_book_id}/copies", status_code=201)
async def add_copy(user_book_id: str, data: CopyCreate, user_id: str = Depends(get_current_user)):
    ub_id = parse_oid(user_book_id, "book id")
    if not await user_books_collection.find_one({"_id": ub_id, "user_id": user_id}, {"_id": 1}):
        raise HTTPException(404, "Book not found")
    shelves = await owned_shelf_ids(user_id, data.shelf_ids)
    copy_id = await _push_copy(user_id, ub_id, data)
    await place_copies(shelves, [(ub_id, copy_id)])
    return await _get_user_book_full(user_id, ub_id)


@router.patch("/{user_book_id}/copies/{copy_id}")
async def edit_copy(user_book_id: str, copy_id: str, data: CopyFields, user_id: str = Depends(get_current_user)):
    ub_id = parse_oid(user_book_id, "book id")
    c_id = parse_oid(copy_id, "copy id")
    changes = data.model_dump(exclude_unset=True)
    sets = {f"copies.$.{k}": v for k, v in changes.items() if v is not None}
    unsets = {f"copies.$.{k}": "" for k, v in changes.items() if v is None}
    update: Dict[str, Any] = {"$currentDate": {"updated_at": True}}
    if sets:
        update["$set"] = sets
    if unsets:
        update["$unset"] = unsets
    res = await user_books_collection.update_one({"_id": ub_id, "user_id": user_id, "copies._id": c_id}, update)
    if not res.matched_count:
        raise HTTPException(404, "Copy not found")
    return await _get_user_book_full(user_id, ub_id)


@router.put("/{user_book_id}/copies/{copy_id}/shelves")
async def set_copy_shelves(
    user_book_id: str, copy_id: str, data: CopyShelves, user_id: str = Depends(get_current_user)
):
    """Make this copy sit on exactly the given shelves."""
    ub_id = parse_oid(user_book_id, "book id")
    c_id = parse_oid(copy_id, "copy id")
    if not await user_books_collection.find_one({"_id": ub_id, "user_id": user_id, "copies._id": c_id}, {"_id": 1}):
        raise HTTPException(404, "Copy not found")
    wanted = await owned_shelf_ids(user_id, data.shelf_ids)
    await shelf_books_collection.delete_many({"copy_id": c_id, "shelf_id": {"$nin": wanted}})
    await place_copies(wanted, [(ub_id, c_id)])
    return await _get_user_book_full(user_id, ub_id)


@router.delete("/{user_book_id}/copies/{copy_id}")
async def delete_copy(user_book_id: str, copy_id: str, user_id: str = Depends(get_current_user)):
    ub_id = parse_oid(user_book_id, "book id")
    c_id = parse_oid(copy_id, "copy id")
    # Only when another copy remains; the last copy goes with the book itself.
    res = await user_books_collection.update_one(
        {"_id": ub_id, "user_id": user_id, "copies._id": c_id, "copies.1": {"$exists": True}},
        {"$pull": {"copies": {"_id": c_id}}, "$currentDate": {"updated_at": True}},
    )
    if not res.matched_count:
        if await user_books_collection.find_one({"_id": ub_id, "user_id": user_id, "copies._id": c_id}, {"_id": 1}):
            raise HTTPException(400, "This is the only copy. Delete the book instead.")
        raise HTTPException(404, "Copy not found")
    await shelf_books_collection.delete_many({"copy_id": c_id})
    return await _get_user_book_full(user_id, ub_id)


# ------------------------------------------------------------------ update
@router.patch("/{user_book_id}")
async def update_user_book(user_book_id: str, data: UserBookUpdate, user_id: str = Depends(get_current_user)):
    oid = parse_oid(user_book_id, "book id")
    user_book = await user_books_collection.find_one({"_id": oid, "user_id": user_id})
    if not user_book:
        raise HTTPException(404, "Book not found")
    book = await books_collection.find_one({"_id": user_book["book_id"]}) or {}

    sets: Dict[str, Any] = {}
    unsets: Dict[str, Any] = {}

    user_updates = data.model_dump(
        exclude_unset=True, include={"genres", "tags", "personal_notes", "rating", "read_status"}
    )
    sets.update(user_updates)

    old_overrides: Dict[str, Any] = dict(user_book.get("overrides") or {})
    new_overrides = dict(old_overrides)
    if data.reset_overrides:
        new_overrides = {}
    if data.overrides is not None:
        for key, value in data.overrides.model_dump(exclude_unset=True).items():
            if key not in OVERRIDABLE_FIELDS:
                continue
            if value is None or value == [] or book.get(key) == value:
                new_overrides.pop(key, None)  # back to the catalog value
            else:
                new_overrides[key] = value

    if new_overrides != old_overrides:
        old_cover = old_overrides.get("cover_url")
        if old_cover and old_cover != new_overrides.get("cover_url"):
            await delete_cover(old_cover)
        if book.get("owner_user_id") == user_id:
            # Private book: the user owns the record, edit it directly.
            book_set = {k: v for k, v in new_overrides.items()}
            if book_set:
                if "cover_url" in book_set and book.get("cover_url") != book_set["cover_url"]:
                    await delete_cover(book.get("cover_url"))
                await books_collection.update_one(
                    {"_id": book["_id"], "owner_user_id": user_id},
                    {"$set": {**book_set, "updated_at": _now()}},
                )
                book.update(book_set)
            new_overrides = {}
        if new_overrides:
            sets["overrides"] = new_overrides
        else:
            unsets["overrides"] = ""

    merged_user = {**user_book, **user_updates}
    sets["search_blob"] = build_search_blob(merged_book(book, new_overrides), merged_user)

    update: Dict[str, Any] = {"$set": sets, "$currentDate": {"updated_at": True}}
    if unsets:
        update["$unset"] = unsets
    await user_books_collection.update_one({"_id": oid}, update)
    return await _get_user_book_full(user_id, oid)


# ------------------------------------------------------------------ delete
@router.delete("")
async def delete_books_globally(data: UserBooksDelete, user_id: str = Depends(get_current_user)):
    ids = await owned_user_book_ids(user_id, data.user_book_ids)
    if not ids:
        raise HTTPException(404, "No matching books")

    docs = [d async for d in user_books_collection.find({"_id": {"$in": ids}}, {"book_id": 1, "overrides": 1})]
    await shelf_books_collection.delete_many({"user_book_id": {"$in": ids}})
    await user_books_collection.delete_many({"_id": {"$in": ids}, "user_id": user_id})

    for d in docs:
        await delete_cover((d.get("overrides") or {}).get("cover_url"))
    # Private books exist only for this user: remove them and their covers.
    async for b in books_collection.find(
        {"_id": {"$in": [d["book_id"] for d in docs]}, "owner_user_id": user_id}, {"cover_url": 1}
    ):
        await delete_cover(b.get("cover_url"))
        await books_collection.delete_one({"_id": b["_id"]})

    return {"message": "Books deleted from your collection and all shelves", "deleted": len(ids)}
