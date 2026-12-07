"""The public link for a user's whole collection ("All my books")."""
from fastapi import APIRouter, Depends, HTTPException
from pymongo.errors import DuplicateKeyError

from app.auth.deps import get_current_user
from app.db.mongodb import user_books_collection, users_collection
from app.models.shelf import CollectionUpdate
from app.routes.shelves import make_slug
from app.utils.ids import parse_oid

router = APIRouter(prefix="/collection", tags=["Collection"])


async def _user(user_id: str) -> dict:
    user = await users_collection.find_one({"_id": parse_oid(user_id)}, {"collection": 1, "name": 1})
    if not user:
        raise HTTPException(401, "Could not validate credentials")
    return user


async def _info(user: dict) -> dict:
    col = user.get("collection") or {}
    return {
        "is_public": bool(col.get("is_public")),
        "slug": col.get("slug"),
        "book_count": await user_books_collection.count_documents({"user_id": str(user["_id"])}),
    }


async def _new_slug(user: dict) -> str:
    for _ in range(5):
        slug = make_slug(user.get("name") or "", fallback="books")
        try:
            await users_collection.update_one({"_id": user["_id"]}, {"$set": {"collection.slug": slug}})
            return slug
        except DuplicateKeyError:
            continue
    raise HTTPException(500, "Could not create a link, please retry")


@router.get("")
async def get_collection(user_id: str = Depends(get_current_user)):
    return await _info(await _user(user_id))


@router.patch("")
async def update_collection(data: CollectionUpdate, user_id: str = Depends(get_current_user)):
    user = await _user(user_id)
    col = user.get("collection") or {}
    if data.is_public and not col.get("slug"):
        col["slug"] = await _new_slug(user)
    await users_collection.update_one({"_id": user["_id"]}, {"$set": {"collection.is_public": data.is_public}})
    col["is_public"] = data.is_public
    user["collection"] = col
    return await _info(user)


@router.post("/regenerate-link")
async def regenerate_collection_link(user_id: str = Depends(get_current_user)):
    """Revoke the current public link by issuing a new one."""
    user = await _user(user_id)
    col = user.get("collection") or {}
    col["slug"] = await _new_slug(user)
    user["collection"] = col
    return await _info(user)
