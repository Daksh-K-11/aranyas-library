"""Pages other people have shared with the signed-in user (restricted access)."""
from fastapi import APIRouter, Depends

from app.auth.deps import get_current_user
from app.db.mongodb import shelves_collection, users_collection
from app.services.access import visibility_of
from app.services.shelf_ops import shelf_counts
from app.utils.ids import parse_oid

router = APIRouter(prefix="/shared", tags=["Shared with me"])


@router.get("")
async def shared_with_me(user_id: str = Depends(get_current_user)):
    shelves = [
        s
        async for s in shelves_collection.find({"access.user_id": user_id}).sort("name", 1)
        if visibility_of(s) == "restricted"
    ]
    owner_ids = {s["user_id"] for s in shelves}
    collections = [
        u
        async for u in users_collection.find(
            {"collection.access.user_id": user_id}, {"name": 1, "email": 1, "collection": 1}
        )
        if visibility_of(u.get("collection")) == "restricted" and (u.get("collection") or {}).get("slug")
    ]
    owners = {
        str(u["_id"]): u
        async for u in users_collection.find(
            {"_id": {"$in": [parse_oid(i) for i in owner_ids]}}, {"name": 1, "email": 1}
        )
    }
    counts = await shelf_counts([s["_id"] for s in shelves])

    def owner_label(u: dict) -> str:
        # The owner chose to share with this person, so showing who it is from is fine.
        return (u.get("name") or "").strip() or u.get("email", "")

    return {
        "shelves": [
            {
                "name": s["name"],
                "slug": s["slug"],
                "owner": owner_label(owners.get(s["user_id"], {})),
                "book_count": counts.get(s["_id"], {}).get("books", 0),
            }
            for s in shelves
        ],
        "collections": [
            {"name": f"{owner_label(u)}'s books", "slug": u["collection"]["slug"], "owner": owner_label(u)}
            for u in collections
        ],
    }
