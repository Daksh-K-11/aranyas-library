"""Old endpoint names from before "libraries" became "shelves".

They call the same code as /shelves so clients built against the old API
(an open browser tab, a cached app build) keep working. Responses carry
both the old ("library") and new ("shelf") keys.
"""
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query, status

from app.auth.deps import get_current_user
from app.db.mongodb import shelf_books_collection, shelves_collection, user_books_collection
from app.models.shelf import ShelfBooksChange, ShelfCreate, ShelfUpdate
from app.models.user_books import ReadStatus
from app.routes import shelves as shelf_routes
from app.utils.ids import parse_oid

library = APIRouter(prefix="/library", tags=["Legacy"], include_in_schema=False)
librarybooks = APIRouter(prefix="/librarybooks", tags=["Legacy"], include_in_schema=False)


@library.post("", status_code=201)
async def create_library(data: ShelfCreate, user_id: str = Depends(get_current_user)):
    return await shelf_routes.create_shelf(data, user_id)


@library.get("")
async def list_libraries(user_id: str = Depends(get_current_user)):
    return await shelf_routes.list_shelves(user_id)


@library.patch("/{library_id}")
async def edit_library(library_id: str, data: ShelfUpdate, user_id: str = Depends(get_current_user)):
    return await shelf_routes.edit_shelf(library_id, data, user_id)


@library.post("/{library_id}/regenerate-link")
async def regenerate_library_link(library_id: str, user_id: str = Depends(get_current_user)):
    return await shelf_routes.regenerate_link(library_id, user_id)


@library.delete("/{library_id}")
async def delete_library(library_id: str, user_id: str = Depends(get_current_user)):
    return await shelf_routes.delete_shelf(library_id, user_id)


@librarybooks.get("/missing-libraries")
async def missing_libraries(user_book_id: str = Query(...), user_id: str = Depends(get_current_user)):
    """Shelves that do / don't hold any copy of the given book."""
    ub_oid = parse_oid(user_book_id, "book id")
    if not await user_books_collection.find_one({"_id": ub_oid, "user_id": user_id}, {"_id": 1}):
        raise HTTPException(404, "Book not found")
    present = await shelf_books_collection.distinct("shelf_id", {"user_book_id": ub_oid})
    out = [
        {"id": str(s["_id"]), "_id": str(s["_id"]), "name": s["name"], "is_public": s.get("is_public", False)}
        async for s in shelves_collection.find({"user_id": user_id, "_id": {"$nin": present}}).sort("name", 1)
    ]
    member = [
        {"id": str(s["_id"]), "name": s["name"]}
        async for s in shelves_collection.find({"user_id": user_id, "_id": {"$in": present}}).sort("name", 1)
    ]
    return {"count": len(out), "libraries": out, "member_of": member}


@librarybooks.post("/{library_id}", status_code=status.HTTP_201_CREATED)
async def add_books_to_library(library_id: str, data: ShelfBooksChange, user_id: str = Depends(get_current_user)):
    return await shelf_routes.add_to_shelf(library_id, data, user_id)


@librarybooks.get("/{library_id}")
async def view_library_books(
    library_id: str,
    user_id: str = Depends(get_current_user),
    q: Optional[str] = Query(None, max_length=200),
    genre: Optional[str] = Query(None, max_length=40),
    read_status: Optional[ReadStatus] = None,
    min_rating: Optional[float] = Query(None, ge=0, le=5),
    page: int = Query(1, ge=1, le=10000),
    page_size: int = Query(24, ge=1, le=60),
    sort: str = Query("added_at", pattern=shelf_routes.SORT_PATTERN),
    order: str = Query("desc", pattern="^(asc|desc)$"),
):
    shelf = await shelf_routes.get_owned_shelf(library_id, user_id)
    return await shelf_routes.list_shelf_books(
        shelf, user_id, q=q, genre=genre, read_status=read_status, min_rating=min_rating,
        page=page, page_size=page_size, sort=sort, order=order,
    )


@librarybooks.delete("/{library_id}")
async def remove_books_from_library(library_id: str, data: ShelfBooksChange, user_id: str = Depends(get_current_user)):
    return await shelf_routes.remove_from_shelf(library_id, data, user_id)
