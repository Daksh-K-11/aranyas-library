"""Helpers around the ``books`` collection.

Two kinds of book live there:
* **catalogue books** (``catalog: true``): shared by everyone, created only
  from the public book APIs (Google Books, Open Library, Library of Congress).
* **private books** (``owner_user_id`` set): typed in by hand. Only their
  owner ever sees them, so a typo or a bad cover can't reach anyone else.

Personal edits to a catalogue book are stored on the user's own entry
(``user_books.overrides``), never on the shared record.
"""
from datetime import datetime, timezone
from typing import Any, Dict, Optional

from bson import ObjectId
from pymongo.errors import DuplicateKeyError

from app.db.mongodb import books_collection, user_books_collection
from app.services.genres import suggest_from_subjects


def visible_filter(user_id: str) -> Dict[str, Any]:
    """Catalogue books plus the user's own private books."""
    return {"$or": [{"owner_user_id": {"$exists": False}}, {"owner_user_id": user_id}]}


def _isbn_or(isbn_13: str, isbn_10: Optional[str]) -> Dict[str, Any]:
    ors: list = [{"isbn_13": isbn_13}]
    if isbn_10:
        ors.append({"isbn_10": isbn_10})
    return {"$or": ors}


def serialize_book(doc: Dict[str, Any]) -> Dict[str, Any]:
    out = {k: v for k, v in doc.items() if k not in ("_id", "owner_user_id", "created_by", "catalog")}
    out["id"] = str(doc["_id"])
    out["is_private"] = "owner_user_id" in doc
    out["authors"] = doc.get("authors") or []
    out["categories"] = doc.get("categories") or []
    out.update(subject_suggestions(out["categories"]))
    return out


def subject_suggestions(categories) -> Dict[str, Any]:
    """Genres/tags the app suggests for a book, from its catalogue subjects."""
    s = suggest_from_subjects(categories)
    return {"suggested_genres": s["genres"], "suggested_tags": s["tags"]}


def strip_nones(d: Dict[str, Any]) -> Dict[str, Any]:
    return {k: v for k, v in d.items() if v is not None and v != [] and v != ""}


async def find_shared_book(isbn_13: str, isbn_10: Optional[str]) -> Optional[Dict[str, Any]]:
    """A catalogue book with this ISBN (never someone's private book)."""
    return await books_collection.find_one({**_isbn_or(isbn_13, isbn_10), "owner_user_id": {"$exists": False}})


async def find_own_private_book(isbn_13: str, isbn_10: Optional[str], user_id: str) -> Optional[Dict[str, Any]]:
    return await books_collection.find_one({**_isbn_or(isbn_13, isbn_10), "owner_user_id": user_id})


async def find_catalog_book(isbn_13: str, isbn_10: Optional[str], user_id: str) -> Optional[Dict[str, Any]]:
    """What an ISBN means for this user: their own hand-entered book if they
    have one, otherwise the shared catalogue book."""
    return await find_own_private_book(isbn_13, isbn_10, user_id) or await find_shared_book(isbn_13, isbn_10)


async def insert_catalog_book(doc: Dict[str, Any]) -> Dict[str, Any]:
    """Insert a shared catalogue book (API data only). If the same ISBN was
    inserted concurrently, return the existing record."""
    now = datetime.now(timezone.utc)
    doc = strip_nones({**doc, "catalog": True, "created_at": now, "updated_at": now})
    doc.pop("owner_user_id", None)
    doc.pop("created_by", None)
    try:
        res = await books_collection.insert_one(doc)
        doc["_id"] = res.inserted_id
        return doc
    except DuplicateKeyError:
        ors = [{"isbn_13": doc.get("isbn_13")}]
        if doc.get("isbn_10"):
            ors.append({"isbn_10": doc["isbn_10"]})
        existing = await books_collection.find_one({"$or": ors, "catalog": True})
        if existing:
            return existing
        # isbn_10 clashed with a book stored under a different isbn_13: drop it.
        doc.pop("isbn_10", None)
        doc.pop("_id", None)
        res = await books_collection.insert_one(doc)
        doc["_id"] = res.inserted_id
        return doc


async def user_book_for(user_id: str, book_id: ObjectId) -> Optional[Dict[str, Any]]:
    return await user_books_collection.find_one({"user_id": user_id, "book_id": book_id}, {"_id": 1, "copies._id": 1})
