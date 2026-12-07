"""One-off data migrations, run on startup before indexes are ensured.

Every step is idempotent (safe to run again after a crash) and each migration
is recorded in ``schema_migrations`` so finished ones are skipped.

2026-12 "shelves + copies + local manual books":
  1. Collections ``libraries`` -> ``shelves`` and ``library_books`` ->
     ``shelf_books``; field ``library_id`` -> ``shelf_id``.
  2. Every ``user_books`` entry gets a ``copies`` array with one copy, and
     every shelf entry points at a specific copy (``copy_id``).
  3. Manually submitted books stop being part of the shared catalogue: each
     becomes a private book of the user(s) who own it. Catalogue books are
     marked ``catalog: true`` so the ISBN unique indexes only cover them.
"""
import logging
from datetime import datetime, timezone

from bson import ObjectId
from pymongo import UpdateOne
from pymongo.errors import OperationFailure

from app.db.mongodb import (
    books_collection,
    db,
    get_covers_bucket,
    migrations_collection,
    shelf_books_collection,
    user_books_collection,
)

log = logging.getLogger("library.migrations")

SHELVES_AND_COPIES = "2026-12-shelves-copies-local-manual-books"


def _now():
    return datetime.now(timezone.utc)


async def _drop_secondary_indexes(coll) -> None:
    for name in list((await coll.index_information()).keys()):
        if name != "_id_":
            await coll.drop_index(name)


async def _rename_collection(old: str, new: str) -> None:
    names = set(await db.list_collection_names())
    if old not in names:
        return
    if new in names:
        if await db[new].count_documents({}) == 0:
            await db[new].drop()
        else:
            raise RuntimeError(f"Both '{old}' and '{new}' contain data; refusing to merge them automatically")

    old_count = await db[old].count_documents({})
    # Old index definitions use old field names: drop them, ensure_indexes
    # creates the new ones afterwards.
    await _drop_secondary_indexes(db[old])
    try:
        await db[old].rename(new)
        log.info("renamed collection %s -> %s (%d docs)", old, new, old_count)
    except OperationFailure as e:
        # Some hosted tiers refuse renameCollection: copy instead and keep
        # the old collection untouched as a backup.
        log.warning("rename %s -> %s refused (%s); copying documents instead", old, new, e)
        batch = []
        async for doc in db[old].find({}):
            batch.append(doc)
            if len(batch) >= 500:
                await db[new].insert_many(batch, ordered=False)
                batch = []
        if batch:
            await db[new].insert_many(batch, ordered=False)
        new_count = await db[new].count_documents({})
        if new_count != old_count:
            raise RuntimeError(f"Copied {new_count} of {old_count} documents from {old} to {new}")
        backup = f"{old}_backup_{_now():%Y%m%d%H%M%S}"
        try:
            await db[old].rename(backup)
        except OperationFailure:
            log.warning("left '%s' in place as a backup; it is no longer used", old)


async def _rename_shelf_fields() -> None:
    res = await shelf_books_collection.update_many(
        {"library_id": {"$exists": True}}, {"$rename": {"library_id": "shelf_id"}}
    )
    if res.modified_count:
        log.info("shelf_books: renamed library_id -> shelf_id on %d rows", res.modified_count)


async def _add_copies() -> None:
    ops = []
    async for ub in user_books_collection.find({"copies": {"$exists": False}}, {"created_at": 1}):
        ops.append(
            UpdateOne(
                {"_id": ub["_id"], "copies": {"$exists": False}},
                {"$set": {"copies": [{"_id": ObjectId(), "added_at": ub.get("created_at") or _now()}]}},
            )
        )
    for i in range(0, len(ops), 500):
        await user_books_collection.bulk_write(ops[i : i + 500], ordered=False)
    if ops:
        log.info("user_books: gave %d entries their first copy", len(ops))


async def _assign_copy_ids() -> None:
    fixed = removed = 0
    async for row in shelf_books_collection.find({"copy_id": {"$exists": False}}, {"user_book_id": 1}):
        ub = await user_books_collection.find_one({"_id": row.get("user_book_id")}, {"copies": 1})
        copies = (ub or {}).get("copies") or []
        if not copies:
            await shelf_books_collection.delete_one({"_id": row["_id"]})
            removed += 1
            continue
        await shelf_books_collection.update_one({"_id": row["_id"]}, {"$set": {"copy_id": copies[0]["_id"]}})
        fixed += 1
    if fixed or removed:
        log.info("shelf_books: set copy_id on %d rows, removed %d orphan rows", fixed, removed)


async def _clone_cover(url: str | None, owner: str) -> str | None:
    if not url or not url.startswith("/covers/") or not ObjectId.is_valid(url.split("/")[-1]):
        return url
    bucket = get_covers_bucket()
    try:
        stream = await bucket.open_download_stream(ObjectId(url.split("/")[-1]))
        data = await stream.read()
    except Exception:
        return None
    new_id = await bucket.upload_from_stream("cover.webp", data, metadata={"owner_user_id": owner})
    return f"/covers/{new_id}"


async def _localize_user_submitted() -> None:
    """Books people typed in by hand are private to whoever owns them."""
    converted = 0
    async for book in books_collection.find({"source": "user_submitted"}):
        users = await user_books_collection.distinct("user_id", {"book_id": book["_id"]})
        creator = book.get("created_by")
        owners = sorted(users, key=lambda u: (u != creator, u)) or ([creator] if creator else [])
        if not owners:
            await books_collection.delete_one({"_id": book["_id"]})
            continue
        first, others = owners[0], owners[1:]
        for other in others:
            clone = {k: v for k, v in book.items() if k not in ("_id", "created_by", "catalog")}
            clone.update(owner_user_id=other, source="manual", updated_at=_now())
            clone["cover_url"] = await _clone_cover(book.get("cover_url"), other)
            if not clone["cover_url"]:
                clone.pop("cover_url")
            res = await books_collection.insert_one(clone)
            await user_books_collection.update_many(
                {"book_id": book["_id"], "user_id": other}, {"$set": {"book_id": res.inserted_id}}
            )
        await books_collection.update_one(
            {"_id": book["_id"]},
            {
                "$set": {"owner_user_id": first, "source": "manual", "updated_at": _now()},
                "$unset": {"created_by": "", "catalog": ""},
            },
        )
        converted += 1
    if converted:
        log.info("books: made %d hand-entered books private to their owners", converted)


async def _mark_catalog() -> None:
    res = await books_collection.update_many(
        {"owner_user_id": {"$exists": False}, "catalog": {"$ne": True}}, {"$set": {"catalog": True}}
    )
    if res.modified_count:
        log.info("books: marked %d catalogue books", res.modified_count)


async def _shelves_and_copies() -> None:
    await _rename_collection("libraries", "shelves")
    await _rename_collection("library_books", "shelf_books")
    await _rename_shelf_fields()
    await _add_copies()
    await _assign_copy_ids()
    # The old ISBN indexes cover every book; private books may now share an
    # ISBN with a catalogue book, so drop them before cloning anything.
    # ensure_indexes recreates them scoped to catalogue books.
    info = await books_collection.index_information()
    for name in ("books_isbn13_idx", "books_isbn10_idx"):
        if name in info and "catalog" not in dict(info[name].get("partialFilterExpression") or {}):
            await books_collection.drop_index(name)
    await _localize_user_submitted()
    await _mark_catalog()


MIGRATIONS = [(SHELVES_AND_COPIES, _shelves_and_copies)]


async def run_migrations() -> None:
    for name, fn in MIGRATIONS:
        if await migrations_collection.find_one({"_id": name}):
            continue
        log.info("running migration %s", name)
        started = _now()
        await fn()
        await migrations_collection.update_one(
            {"_id": name}, {"$set": {"started_at": started, "finished_at": _now()}}, upsert=True
        )
        log.info("migration %s finished", name)
