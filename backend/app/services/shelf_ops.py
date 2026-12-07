"""Shelves and the copies placed on them.

A user owns *books* (``user_books``). Each book has one or more physical
*copies* (``user_books.copies``). A *shelf* holds copies: one copy can be on
many shelves, and a shelf can hold several copies of the same book.
"""
from datetime import datetime, timezone
from typing import Dict, Iterable, List, Optional

from bson import ObjectId
from fastapi import HTTPException
from pymongo import UpdateOne

from app.db.mongodb import shelf_books_collection, shelves_collection, user_books_collection
from app.utils.ids import parse_oid, parse_oids


def _now():
    return datetime.now(timezone.utc)


def new_copy(fields: Optional[dict] = None, when=None) -> dict:
    doc = {"_id": ObjectId(), "added_at": when or _now()}
    for k in ("label", "condition", "notes"):
        if fields and fields.get(k):
            doc[k] = fields[k]
    return doc


async def get_owned_shelf(shelf_id: str, user_id: str) -> Dict:
    shelf = await shelves_collection.find_one({"_id": parse_oid(shelf_id, "shelf id"), "user_id": user_id})
    if not shelf:
        raise HTTPException(404, "Shelf not found")
    return shelf


async def owned_user_book_ids(user_id: str, ids: Iterable[str]) -> List[ObjectId]:
    """Return only the ids that belong to ``user_id``."""
    oids = parse_oids(ids, "book id")
    if not oids:
        return []
    cursor = user_books_collection.find({"_id": {"$in": oids}, "user_id": user_id}, {"_id": 1})
    return [d["_id"] async for d in cursor]


async def owned_shelf_ids(user_id: str, shelf_ids: Iterable[str]) -> List[ObjectId]:
    oids = parse_oids(shelf_ids, "shelf id")
    if not oids:
        return []
    owned = [d["_id"] async for d in shelves_collection.find({"_id": {"$in": oids}, "user_id": user_id}, {"_id": 1})]
    if len(owned) != len(oids):
        raise HTTPException(404, "Shelf not found")
    return owned


async def owned_copies(user_id: str, copy_ids: Iterable[str]) -> List[tuple]:
    """Resolve copy ids to (user_book_id, copy_id) pairs the user owns."""
    oids = parse_oids(copy_ids, "copy id")
    if not oids:
        return []
    pairs = []
    async for ub in user_books_collection.find({"user_id": user_id, "copies._id": {"$in": oids}}, {"copies._id": 1}):
        for c in ub.get("copies") or []:
            if c["_id"] in oids:
                pairs.append((ub["_id"], c["_id"]))
    if len(pairs) != len(oids):
        raise HTTPException(404, "Copy not found")
    return pairs


async def place_copies(shelf_ids: List[ObjectId], pairs: List[tuple]) -> int:
    """Put (user_book_id, copy_id) pairs on shelves. Returns rows added."""
    if not shelf_ids or not pairs:
        return 0
    now = _now()
    ops = [
        UpdateOne(
            {"shelf_id": s, "copy_id": c},
            {"$setOnInsert": {"shelf_id": s, "copy_id": c, "user_book_id": ub, "added_at": now}},
            upsert=True,
        )
        for s in shelf_ids
        for ub, c in pairs
    ]
    res = await shelf_books_collection.bulk_write(ops, ordered=False)
    if res.upserted_count:
        await shelves_collection.update_many({"_id": {"$in": shelf_ids}}, {"$set": {"updated_at": now}})
    return res.upserted_count


async def place_books(shelf_ids: List[ObjectId], user_book_ids: List[ObjectId]) -> int:
    """Whole-book placement: a book already on a shelf (any copy) is left as
    is; otherwise its first copy goes on the shelf."""
    if not shelf_ids or not user_book_ids:
        return 0
    first_copy = {}
    async for ub in user_books_collection.find({"_id": {"$in": user_book_ids}}, {"copies": {"$slice": 1}}):
        if ub.get("copies"):
            first_copy[ub["_id"]] = ub["copies"][0]["_id"]
    added = 0
    for s in shelf_ids:
        present = set(await shelf_books_collection.distinct("user_book_id", {"shelf_id": s, "user_book_id": {"$in": user_book_ids}}))
        pairs = [(ub, first_copy[ub]) for ub in user_book_ids if ub in first_copy and ub not in present]
        added += await place_copies([s], pairs)
    return added


async def shelf_counts(shelf_ids: List[ObjectId]) -> Dict[ObjectId, Dict[str, int]]:
    """Distinct books and total copies per shelf."""
    out: Dict[ObjectId, Dict[str, int]] = {}
    if not shelf_ids:
        return out
    async for row in shelf_books_collection.aggregate(
        [
            {"$match": {"shelf_id": {"$in": shelf_ids}}},
            {"$group": {"_id": {"s": "$shelf_id", "b": "$user_book_id"}, "copies": {"$sum": 1}}},
            {"$group": {"_id": "$_id.s", "books": {"$sum": 1}, "copies": {"$sum": "$copies"}}},
        ]
    ):
        out[row["_id"]] = {"books": row["books"], "copies": row["copies"]}
    return out


def shelf_user_books_stages(shelf_id, user_id: Optional[str], match: dict) -> list:
    """Turn a shelf's rows into user_books documents, one per book, with
    ``added_at`` (latest copy added) and ``copies_here`` (copies on this shelf)."""
    ub_match = {**match}
    if user_id is not None:
        ub_match["user_id"] = user_id
    return [
        {"$match": {"shelf_id": shelf_id}},
        {"$group": {"_id": "$user_book_id", "added_at": {"$max": "$added_at"}, "copies_here": {"$sum": 1}}},
        {
            "$lookup": {
                "from": "user_books",
                "localField": "_id",
                "foreignField": "_id",
                "as": "ub",
                "pipeline": [{"$match": ub_match}] if ub_match else [],
            }
        },
        {"$unwind": "$ub"},
        {
            "$replaceRoot": {
                "newRoot": {"$mergeObjects": ["$ub", {"added_at": "$added_at", "copies_here": "$copies_here"}]}
            }
        },
    ]
