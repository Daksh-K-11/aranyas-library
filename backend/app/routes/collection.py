"""The shareable link for a user's whole collection ("All my books")."""
from fastapi import APIRouter, Depends, HTTPException
from pymongo.errors import DuplicateKeyError

from app.auth.deps import get_current_user
from app.db.mongodb import user_books_collection, users_collection
from app.models.shelf import AccessAdd, CollectionUpdate
from app.routes.shelves import make_slug
from app.services.access import resolve_invitee, serialize_access, visibility_fields, visibility_of
from app.utils.ids import parse_oid

router = APIRouter(prefix="/collection", tags=["Collection"])


async def _user(user_id: str) -> dict:
    user = await users_collection.find_one({"_id": parse_oid(user_id)}, {"collection": 1, "name": 1})
    if not user:
        raise HTTPException(401, "Could not validate credentials")
    return user


async def _info(user: dict) -> dict:
    col = user.get("collection") or {}
    visibility = visibility_of(col)
    return {
        "visibility": visibility,
        "is_public": visibility == "public",
        "slug": col.get("slug"),
        "access": serialize_access(col),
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
    visibility = data.resolved_visibility()
    if visibility != "private" and not col.get("slug"):
        await _new_slug(user)
    await users_collection.update_one({"_id": user["_id"]}, {"$set": visibility_fields(visibility, "collection.")})
    return await _info(await _user(user_id))


@router.post("/regenerate-link")
async def regenerate_collection_link(user_id: str = Depends(get_current_user)):
    """Revoke the current link by issuing a new one."""
    user = await _user(user_id)
    await _new_slug(user)
    return await _info(await _user(user_id))


@router.post("/access", status_code=201)
async def add_collection_access(data: AccessAdd, user_id: str = Depends(get_current_user)):
    """Let another account (by email) open the collection when it is restricted."""
    user = await _user(user_id)
    entry = await resolve_invitee(data.email, user_id, (user.get("collection") or {}).get("access") or [])
    res = await users_collection.update_one(
        {"_id": user["_id"], "collection.access.user_id": {"$ne": entry["user_id"]}},
        {"$push": {"collection.access": entry}},
    )
    if not res.modified_count:
        raise HTTPException(409, "That account already has access.")
    return await _info(await _user(user_id))


@router.delete("/access/{member_id}")
async def remove_collection_access(member_id: str, user_id: str = Depends(get_current_user)):
    user = await _user(user_id)
    await users_collection.update_one(
        {"_id": user["_id"]}, {"$pull": {"collection.access": {"user_id": member_id}}}
    )
    return await _info(await _user(user_id))
