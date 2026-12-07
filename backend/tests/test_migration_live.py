"""Migration test against a real (throwaway) MongoDB database.

Runs only when MIGRATION_TEST_DB is set, e.g.

    MIGRATION_TEST_DB=library_migtest python -m pytest tests/test_migration_live.py -q

The database named there is dropped and rebuilt in the old (pre-shelves)
shape, migrated, checked, and dropped again.
"""
import asyncio
import os
from datetime import datetime, timezone

import pytest
from bson import ObjectId

TEST_DB = os.environ.get("MIGRATION_TEST_DB")
pytestmark = pytest.mark.skipif(not TEST_DB or TEST_DB == "library", reason="set MIGRATION_TEST_DB to a throwaway db")

if TEST_DB and TEST_DB != "library":
    os.environ["DB_NAME"] = TEST_DB


def now():
    return datetime.now(timezone.utc)


async def build_old_db(db):
    await db.client.drop_database(db.name)
    alice, bob, carol = "a" * 24, "b" * 24, "c" * 24
    # old indexes, including the ones that would break a naive field rename
    await db.books.create_index("isbn_13", unique=True, partialFilterExpression={"isbn_13": {"$type": "string"}}, name="books_isbn13_idx")
    await db.library_books.create_index([("library_id", 1), ("user_book_id", 1)], unique=True, name="lb_library_userbook_unique_idx")
    await db.libraries.create_index("slug", unique=True, name="libs_slug_unique_idx")

    from app.db.mongodb import get_covers_bucket

    cover_id = await get_covers_bucket().upload_from_stream("cover.webp", b"fake-webp", metadata={"owner_user_id": alice})
    api_book = (await db.books.insert_one({"title": "API", "isbn_13": "9780451524935", "source": "api"})).inserted_id
    legacy_book = (await db.books.insert_one({"title": "Legacy", "isbn_13": "9780441172719"})).inserted_id
    shared_manual = (await db.books.insert_one({
        "title": "Typed", "isbn_13": "9798000000001", "source": "user_submitted", "created_by": alice,
        "cover_url": f"/covers/{cover_id}",
    })).inserted_id
    orphan_manual = (await db.books.insert_one({"title": "Orphan", "isbn_13": "9798000000002", "source": "user_submitted", "created_by": carol})).inserted_id
    private = (await db.books.insert_one({"title": "Zine", "source": "manual", "owner_user_id": bob})).inserted_id

    ubs = {}
    for user, book in [(alice, api_book), (alice, shared_manual), (bob, shared_manual), (bob, legacy_book), (bob, private)]:
        ubs[(user, book)] = (await db.user_books.insert_one({"user_id": user, "book_id": book, "created_at": now()})).inserted_id
    lib_a = (await db.libraries.insert_one({"user_id": alice, "name": "A", "slug": "a-1", "is_public": True})).inserted_id
    lib_b = (await db.libraries.insert_one({"user_id": bob, "name": "B", "slug": "b-1"})).inserted_id
    # the same book on two libraries
    for lib, key in [(lib_a, (alice, api_book)), (lib_a, (alice, shared_manual)), (lib_b, (bob, shared_manual)), (lib_b, (bob, private))]:
        await db.library_books.insert_one({"library_id": lib, "user_book_id": ubs[key], "added_at": now()})
    await db.library_books.insert_one({"library_id": lib_b, "user_book_id": ObjectId(), "added_at": now()})  # orphan row
    return dict(alice=alice, bob=bob, carol=carol, api_book=api_book, shared_manual=shared_manual,
                orphan_manual=orphan_manual, private=private, ubs=ubs, lib_a=lib_a, lib_b=lib_b, cover_id=cover_id)


async def scenario():
    from app.db import mongodb
    from app.db.indexes import ensure_indexes
    from app.db.migrations import run_migrations

    db = mongodb.db
    assert db.name == TEST_DB
    ids = await build_old_db(db)

    await run_migrations()
    await ensure_indexes()

    names = set(await db.list_collection_names())
    assert {"shelves", "shelf_books"} <= names and not ({"libraries", "library_books"} & names)
    assert await db.shelf_books.count_documents({}) == 4  # orphan row dropped
    assert await db.shelf_books.count_documents({"library_id": {"$exists": True}}) == 0
    assert await db.user_books.count_documents({"copies.0": {"$exists": True}}) == 5
    async for row in db.shelf_books.find({}):
        ub = await db.user_books.find_one({"_id": row["user_book_id"], "copies._id": row["copy_id"]})
        assert ub is not None

    # hand-entered book used by two people: original goes to its creator,
    # the other user gets an independent private copy with its own cover file
    original = await db.books.find_one({"_id": ids["shared_manual"]})
    assert original["owner_user_id"] == ids["alice"] and original["source"] == "manual"
    assert "created_by" not in original and "catalog" not in original
    bob_ub = await db.user_books.find_one({"_id": ids["ubs"][(ids["bob"], ids["shared_manual"])]})
    clone = await db.books.find_one({"_id": bob_ub["book_id"]})
    assert clone["_id"] != original["_id"] and clone["owner_user_id"] == ids["bob"] and clone["isbn_13"] == "9798000000001"
    assert clone["cover_url"] != original["cover_url"] and clone["cover_url"].startswith("/covers/")
    orphan = await db.books.find_one({"_id": ids["orphan_manual"]})
    assert orphan["owner_user_id"] == ids["carol"]

    assert await db.books.count_documents({"catalog": True}) == 2  # api + legacy
    assert await db.books.count_documents({"catalog": True, "owner_user_id": {"$exists": True}}) == 0

    # a catalogue book may now share an ISBN with private books
    await db.books.insert_one({"title": "API typed", "isbn_13": "9798000000001", "catalog": True})
    with pytest.raises(Exception):
        await db.books.insert_one({"title": "dup", "isbn_13": "9798000000001", "catalog": True})

    # running again changes nothing
    snapshot = sorted([str(d) async for d in db.shelf_books.find({}, {"_id": 0})])
    await run_migrations()
    await ensure_indexes()
    assert sorted([str(d) async for d in db.shelf_books.find({}, {"_id": 0})]) == snapshot

    # an interrupted run (no completion record) resumes safely
    await db.schema_migrations.delete_many({})
    await run_migrations()
    assert sorted([str(d) async for d in db.shelf_books.find({}, {"_id": 0})]) == snapshot
    assert await db.user_books.count_documents({"copies.1": {"$exists": True}}) == 0  # no duplicate copies

    await db.client.drop_database(db.name)


def test_migration():
    asyncio.run(scenario())
