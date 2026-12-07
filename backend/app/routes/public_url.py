"""Read-only shared pages: a shelf, or a user's whole collection.

Who may open a page depends on its visibility (see services/access.py):
public pages need nothing, restricted pages need a signed-in account the
owner invited, private pages are only for the owner. Unknown and private
links give the same 404 so private slugs can't be confirmed.

Only catalogue-style data is exposed (title, authors, cover, description,
genres). Ratings, notes, tags, reading status and ids never are, not even to
invited accounts.
"""
import re
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request

from app.auth.deps import get_optional_user
from app.core.ratelimit import limiter
from app.db.mongodb import shelf_books_collection, shelves_collection, user_books_collection, users_collection
from app.services.access import check_view, visibility_of
from app.services.listing import PUBLIC_PROJECTION, build_listing_pipeline, run_listing, serialize_public
from app.services.shelf_ops import shelf_counts, shelf_user_books_stages

router = APIRouter(prefix="/public", tags=["Public"])

SORT = "^(added_at|title|author|published_year)$"
_SLUG = re.compile(r"^[a-z0-9-]{1,80}$")


def _check_slug(slug: str, what: str) -> None:
    if not _SLUG.match(slug or ""):
        raise HTTPException(404, f"{what} not found")


def _search_stages(q: Optional[str]) -> list:
    """Public search uses catalogue-ish fields only, never notes or tags."""
    if not q or not q.strip():
        return []
    terms = [re.escape(t) for t in q.strip().split()[:8]]
    return [
        {"$lookup": {"from": "books", "localField": "book_id", "foreignField": "_id", "as": "_b"}},
        {"$unwind": "$_b"},
        {"$addFields": {"_b": {"$mergeObjects": ["$_b", {"$ifNull": ["$overrides", {}]}]}}},
        {
            "$match": {
                "$and": [
                    {
                        "$or": [
                            {"_b.title": {"$regex": t, "$options": "i"}},
                            {"_b.authors": {"$regex": t, "$options": "i"}},
                            {"genres": {"$regex": t, "$options": "i"}},
                        ]
                    }
                    for t in terms
                ]
            }
        },
        {"$project": {"_b": 0}},
    ]


def _sort_for_collection(sort: str) -> str:
    # A collection has no "added to shelf" date: use when the book was added.
    return "created_at" if sort == "added_at" else sort


def _viewer_role(owner_id: str, viewer_id: Optional[str]) -> str:
    return "owner" if viewer_id and viewer_id == owner_id else ("member" if viewer_id else "anonymous")


# ----------------------------------------------------------------- shelves
async def _find_shelf(slug: str) -> dict:
    _check_slug(slug, "Shelf")
    shelf = await shelves_collection.find_one({"slug": slug})
    if not shelf:
        raise HTTPException(404, "Shelf not found")
    return shelf


async def _shelf_page(slug, q, genre, page, page_size, sort, order, viewer):
    shelf = await _find_shelf(slug)
    denied = check_view(shelf["user_id"], shelf, viewer)
    if denied is not None:
        return denied
    match = {"genres": genre} if genre else {}
    pipeline = shelf_user_books_stages(shelf["_id"], shelf["user_id"], match) + _search_stages(q)
    pipeline += build_listing_pipeline(sort=sort, order=order, page=page, page_size=page_size, project=PUBLIC_PROJECTION)
    result = await run_listing(shelf_books_collection, pipeline, page, page_size, serialize_public)

    genres = await shelf_books_collection.aggregate(
        shelf_user_books_stages(shelf["_id"], shelf["user_id"], {})
        + [{"$unwind": "$genres"}, {"$group": {"_id": "$genres"}}, {"$limit": 200}]
    ).to_list(length=200)
    counts = (await shelf_counts([shelf["_id"]])).get(shelf["_id"], {})
    info = {
        "kind": "shelf",
        "name": shelf["name"],
        "visibility": visibility_of(shelf),
        "viewer": _viewer_role(shelf["user_id"], viewer),
        "book_count": counts.get("books", 0),
        "copy_count": counts.get("copies", 0),
        "genres": sorted((g["_id"] for g in genres if isinstance(g["_id"], str)), key=str.casefold),
        "updated_at": shelf.get("updated_at"),
    }
    result["shelf"] = info
    result["library"] = info  # old name
    return result


@router.get("/shelf/{slug}")
@limiter.limit("120/minute")
async def view_public_shelf(
    request: Request,
    slug: str,
    q: Optional[str] = Query(None, max_length=200),
    genre: Optional[str] = Query(None, max_length=40),
    page: int = Query(1, ge=1, le=10000),
    page_size: int = Query(24, ge=1, le=60),
    sort: str = Query("added_at", pattern=SORT),
    order: str = Query("desc", pattern="^(asc|desc)$"),
    viewer: Optional[str] = Depends(get_optional_user),
):
    return await _shelf_page(slug, q, genre, page, page_size, sort, order, viewer)


@router.get("/shelf/{slug}/meta")
@limiter.limit("120/minute")
async def public_shelf_meta(request: Request, slug: str):
    """Small payload for page titles / link previews: public pages only, so
    a restricted page's name never appears in link previews."""
    shelf = await _find_shelf(slug)
    if visibility_of(shelf) != "public":
        raise HTTPException(404, "Shelf not found")
    counts = (await shelf_counts([shelf["_id"]])).get(shelf["_id"], {})
    return {"name": shelf["name"], "book_count": counts.get("books", 0)}


# Old URLs from before "libraries" became "shelves".
@router.get("/library/{slug}", include_in_schema=False)
@limiter.limit("120/minute")
async def view_public_library(
    request: Request,
    slug: str,
    q: Optional[str] = Query(None, max_length=200),
    genre: Optional[str] = Query(None, max_length=40),
    page: int = Query(1, ge=1, le=10000),
    page_size: int = Query(24, ge=1, le=60),
    sort: str = Query("added_at", pattern=SORT),
    order: str = Query("desc", pattern="^(asc|desc)$"),
    viewer: Optional[str] = Depends(get_optional_user),
):
    return await _shelf_page(slug, q, genre, page, page_size, sort, order, viewer)


@router.get("/library/{slug}/meta", include_in_schema=False)
@limiter.limit("120/minute")
async def public_library_meta(request: Request, slug: str):
    return await public_shelf_meta(request, slug)


# --------------------------------------------------------------- collection
async def _find_collection_owner(slug: str) -> dict:
    _check_slug(slug, "Collection")
    user = await users_collection.find_one({"collection.slug": slug}, {"name": 1, "collection": 1})
    if not user:
        raise HTTPException(404, "Collection not found")
    return user


def _collection_name(user: dict) -> str:
    name = (user.get("name") or "").strip()
    return f"{name}'s books" if name else "A personal library"


async def _shelves_visible_to(owner_id: str, viewer: Optional[str]) -> list:
    """The owner's other shelves this viewer may open, for browsing."""
    out = []
    async for s in shelves_collection.find({"user_id": owner_id}).sort("name", 1):
        if check_view(owner_id, s, viewer) is None and (visibility_of(s) != "private"):
            out.append(s)
    return out


@router.get("/collection/{slug}")
@limiter.limit("120/minute")
async def view_public_collection(
    request: Request,
    slug: str,
    q: Optional[str] = Query(None, max_length=200),
    genre: Optional[str] = Query(None, max_length=40),
    page: int = Query(1, ge=1, le=10000),
    page_size: int = Query(24, ge=1, le=60),
    sort: str = Query("added_at", pattern=SORT),
    order: str = Query("desc", pattern="^(asc|desc)$"),
    viewer: Optional[str] = Depends(get_optional_user),
):
    user = await _find_collection_owner(slug)
    owner_id = str(user["_id"])
    collection = user.get("collection") or {}
    denied = check_view(owner_id, collection, viewer)
    if denied is not None:
        return denied

    match = {"user_id": owner_id}
    if genre:
        match["genres"] = genre
    pipeline = [{"$match": match}] + _search_stages(q)
    pipeline += build_listing_pipeline(
        sort=_sort_for_collection(sort), order=order, page=page, page_size=page_size, project=PUBLIC_PROJECTION
    )
    result = await run_listing(user_books_collection, pipeline, page, page_size, serialize_public)

    genres = await user_books_collection.distinct("genres", {"user_id": owner_id})
    shelves = await _shelves_visible_to(owner_id, viewer)
    counts = await shelf_counts([s["_id"] for s in shelves])
    result["collection"] = {
        "kind": "collection",
        "name": _collection_name(user),
        "visibility": visibility_of(collection),
        "viewer": _viewer_role(owner_id, viewer),
        "book_count": await user_books_collection.count_documents({"user_id": owner_id}),
        "genres": sorted((g for g in genres if isinstance(g, str)), key=str.casefold),
        # the owner's other pages this visitor can open, to browse by shelf
        "shelves": [
            {
                "name": s["name"],
                "slug": s["slug"],
                "visibility": visibility_of(s),
                "book_count": counts.get(s["_id"], {}).get("books", 0),
            }
            for s in shelves
        ],
    }
    return result


@router.get("/collection/{slug}/meta")
@limiter.limit("120/minute")
async def public_collection_meta(request: Request, slug: str):
    user = await _find_collection_owner(slug)
    if visibility_of(user.get("collection")) != "public":
        raise HTTPException(404, "Collection not found")
    return {
        "name": _collection_name(user),
        "book_count": await user_books_collection.count_documents({"user_id": str(user["_id"])}),
    }
