"""End-to-end test of shelves, copies, the collection link and local-only
hand-entered data, against a running API.

    DB_NAME=<same db as the API> python scripts/smoke_shelves.py [base_url]

Creates two throwaway users (smoke-*@example.com) and removes everything
they created at the end.
"""
import asyncio
import io
import json
import os
import secrets
import sys

import httpx
from PIL import Image

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

BASE = next((a for a in sys.argv[1:] if a.startswith("http")), "http://localhost:8000")
passed = failed = 0


def check(name, cond, extra=""):
    global passed, failed
    if cond:
        passed += 1
        print(f"  ok   {name}")
    else:
        failed += 1
        print(f"  FAIL {name} {str(extra)[:400]}")


async def plant_code(email, purpose, code):
    from datetime import datetime, timedelta, timezone

    from app.db.mongodb import otp_codes_collection
    from app.services.otp import _hash

    await asyncio.sleep(1.5)
    now = datetime.now(timezone.utc)
    await otp_codes_collection.update_one(
        {"email": email, "purpose": purpose},
        {"$set": {"code_hash": _hash(email, purpose, code), "attempts": 0, "created_at": now,
                  "expires_at": now + timedelta(minutes=10)}},
        upsert=True,
    )


async def user(c, tag):
    email = f"smoke-{tag}-{secrets.token_hex(4)}@example.com"
    await c.post("/auth/register", json={"email": email, "password": "Sm0ke-test-pass", "name": f"Smoke {tag}"})
    await plant_code(email, "verify", "123456")
    r = await c.post("/auth/verify-email", json={"email": email, "code": "123456"})
    return email, {"Authorization": f"Bearer {r.json()['access_token']}"}


def random_isbn():
    from app.utils.isbn import isbn13_check_digit

    core = "9798" + "".join(secrets.choice("0123456789") for _ in range(8))
    return core + isbn13_check_digit(core)


def jpeg():
    buf = io.BytesIO()
    Image.new("RGB", (600, 900), (120, 40, 40)).save(buf, format="JPEG")
    return buf.getvalue()


async def main():
    async with httpx.AsyncClient(base_url=BASE, timeout=60) as c:
        email_a, A = await user(c, "a")
        email_b, B = await user(c, "b")
        try:
            await run(c, A, B)
        finally:
            await cleanup(c, [A, B], [email_a, email_b])
    print(f"\n{passed} passed, {failed} failed")
    sys.exit(1 if failed else 0)


async def run(c, A, B):
    print("shelves")
    r = await c.post("/shelves", json={"name": "Favourites", "is_public": True}, headers=A)
    check("create shelf", r.status_code == 201 and r.json()["shelf"]["name"] == "Favourites", r.text)
    fav = r.json()["shelf"]
    r = await c.post("/shelves", json={"name": "Lent out"}, headers=A)
    lent = r.json()["shelf"]
    r = await c.get("/shelves", headers=A)
    check("list shelves", [s["name"] for s in r.json()] == ["Favourites", "Lent out"], r.text)

    print("add + copies")
    r = await c.get("/isbn", params={"isbn": "9780451524935"}, headers=A)
    check("lookup catalogue book", r.status_code == 200 and r.json()["owned_copies"] == 0, r.text)
    book = r.json()
    r = await c.post("/books", json={"book_id": book["id"], "rating": 4.5, "shelf_ids": [fav["id"]],
                                     "copy_info": {"label": "Paperback"}}, headers=A)
    check("add book with first copy on a shelf", r.status_code == 201 and r.json()["created"], r.text)
    item = r.json()["item"]
    ub = item["user_book_id"]
    check("one copy, labelled", item["copy_count"] == 1 and item["copies"][0]["label"] == "Paperback", item)
    first_copy = item["copies"][0]["id"]

    r = await c.get("/isbn", params={"isbn": "9780451524935"}, headers=A)
    check("lookup shows owned copies", r.json()["owned_copies"] == 1 and r.json()["user_book_id"] == ub, r.text)
    r = await c.post("/books", json={"book_id": book["id"], "add_copy": True, "shelf_ids": [fav["id"]],
                                     "copy_info": {"label": "Hardcover"}}, headers=A)
    j = r.json()
    check("add another copy to the same shelf", r.status_code == 201 and j["copy_added"] and j["item"]["copy_count"] == 2, r.text)
    second_copy = [x["id"] for x in j["item"]["copies"] if x["label"] == "Hardcover"][0]
    check("rating/notes stay on the book", j["item"]["rating"] == 4.5)

    r = await c.post("/books", json={"book_id": book["id"], "shelf_ids": [lent["id"]]}, headers=A)
    check("old-style re-add only shelves it (no new copy)", not r.json()["copy_added"] and r.json()["item"]["copy_count"] == 2, r.text)

    r = await c.post(f"/books/{ub}/copies", json={"label": "Signed", "shelf_ids": [lent["id"]]}, headers=A)
    j = r.json()
    check("POST copies adds a third copy", r.status_code == 201 and j["copy_count"] == 3, r.text)
    third_copy = [x["id"] for x in j["copies"] if x["label"] == "Signed"][0]
    check("detail lists shelves per copy",
          set(next(x for x in j["copies"] if x["id"] == third_copy)["shelf_ids"]) == {lent["id"]}, j["copies"])

    r = await c.get(f"/shelves/{fav['id']}/books", headers=A)
    j = r.json()
    check("shelf shows one book with 2 copies here", j["total"] == 1 and j["items"][0]["copies_here"] == 2, r.text)
    r = await c.get(f"/shelves/{lent['id']}/books", headers=A)
    check("other shelf shows the book once", r.json()["total"] == 1 and r.json()["items"][0]["copies_here"] == 2, r.text)
    r = await c.get("/shelves", headers=A)
    counts = {s["name"]: (s["book_count"], s["copy_count"]) for s in r.json()}
    check("shelf counts: books vs copies", counts == {"Favourites": (1, 2), "Lent out": (1, 2)}, counts)

    r = await c.put(f"/books/{ub}/copies/{second_copy}/shelves", json={"shelf_ids": [lent["id"]]}, headers=A)
    by_id = {x["id"]: set(x["shelf_ids"]) for x in r.json()["copies"]}
    # the first copy is on both shelves (the old-style re-add above put it on "Lent out")
    check("move a copy between shelves", by_id[second_copy] == {lent["id"]} and by_id[first_copy] == {fav["id"], lent["id"]}, by_id)
    r = await c.patch(f"/books/{ub}/copies/{first_copy}", json={"label": "Old paperback", "condition": "Worn"}, headers=A)
    cp = next(x for x in r.json()["copies"] if x["id"] == first_copy)
    check("edit copy label/condition", cp["label"] == "Old paperback" and cp["condition"] == "Worn", cp)
    r = await c.patch(f"/books/{ub}/copies/{first_copy}", json={"condition": None}, headers=A)
    cp = next(x for x in r.json()["copies"] if x["id"] == first_copy)
    check("clear copy condition", cp["condition"] is None and cp["label"] == "Old paperback", cp)

    r = await c.delete(f"/books/{ub}/copies/{third_copy}", headers=A)
    check("delete a copy", r.status_code == 200 and r.json()["copy_count"] == 2, r.text)
    r = await c.get(f"/shelves/{lent['id']}/books", headers=A)
    # "Lent out" had copies 1, 2 and 3; copy 3 is gone
    check("deleted copy left its shelves", r.json()["items"][0]["copies_here"] == 2, r.text)

    print("ownership")
    r = await c.delete(f"/books/{ub}/copies/{first_copy}", headers=B)
    check("B can't delete A's copy", r.status_code == 404)
    r = await c.put(f"/books/{ub}/copies/{first_copy}/shelves", json={"shelf_ids": []}, headers=B)
    check("B can't move A's copy", r.status_code == 404)
    r = await c.post("/shelves", json={"name": "B shelf"}, headers=B)
    b_shelf = r.json()["shelf"]
    r = await c.post(f"/shelves/{b_shelf['id']}/books", json={"copy_ids": [first_copy]}, headers=B)
    check("B can't put A's copy on B's shelf", r.status_code == 404)
    r = await c.post(f"/books/{ub}/copies", json={"shelf_ids": [b_shelf["id"]]}, headers=A)
    check("A can't use B's shelf", r.status_code == 404)

    print("remove from shelf")
    r = await c.request("DELETE", f"/shelves/{fav['id']}/books", json={"user_book_ids": [ub]}, headers=A)
    check("take a book off a shelf", r.status_code == 200 and r.json()["removed"] >= 1, r.text)
    r = await c.post(f"/shelves/{fav['id']}/books", json={"copy_ids": [first_copy, second_copy]}, headers=A)
    check("put specific copies on a shelf", r.json()["added"] == 2, r.text)

    print("hand-entered books stay local")
    isbn = random_isbn()
    data = {"title": "Hand Typed Book", "authors": ["Someone"], "isbn": isbn, "shelf_ids": [fav["id"]]}
    r = await c.post("/books/manual", data={"data": json.dumps(data)},
                     files={"cover": ("c.jpg", jpeg(), "image/jpeg")}, headers=A)
    check("manual add", r.status_code == 201 and r.json()["item"]["book"]["is_private"], r.text)
    manual_ub = r.json()["item"]["user_book_id"]
    r = await c.get("/isbn", params={"isbn": isbn}, headers=B)
    check("other users never see it", r.status_code == 404, r.text)
    r = await c.post("/books/manual", data={"data": json.dumps({**data, "copy_info": {"label": "Second"}})}, headers=A)
    check("manual add of an owned ISBN adds a copy", r.json().get("copy_added") and r.json()["item"]["copy_count"] == 2, r.text)
    check("...under the same book", r.json()["item"]["user_book_id"] == manual_ub)

    r = await c.get("/isbn", params={"isbn": "9780451524935"}, headers=B)
    r = await c.post("/books", json={"book_id": r.json()["id"]}, headers=B)
    ub_b = r.json()["item"]["user_book_id"]
    r = await c.post("/covers", files={"file": ("c.jpg", jpeg(), "image/jpeg")}, headers=B)
    new_cover = r.json()["cover_url"]
    r = await c.patch(f"/books/{ub_b}", json={"overrides": {"cover_url": new_cover, "title": "B's Own Title"}}, headers=B)
    check("B's edits apply to B", r.json()["book"]["cover_url"] == new_cover and r.json()["book"]["title"] == "B's Own Title")
    r = await c.get(f"/books/{ub}", headers=A)
    check("A never sees B's cover or title", r.json()["book"]["cover_url"] != new_cover and r.json()["book"]["title"] != "B's Own Title")
    r = await c.get("/isbn", params={"isbn": "9780451524935"}, headers=A)
    check("shared catalogue record unchanged", r.json()["title"] != "B's Own Title" and r.json().get("cover_url") != new_cover)

    print("public links")
    r = await c.get(f"/public/shelf/{fav['slug']}")
    j = r.json()
    check("public shelf", r.status_code == 200 and j["total"] == 2, r.text)
    leaked = {"rating", "read_status", "personal_notes", "tags", "user_book_id", "copies_here"} & set(j["items"][0])
    check("public shelf hides private fields", not leaked, leaked)
    by_title = {i["title"]: i for i in j["items"]}
    check("public shelf shows copy count", any(i["copies"] == 2 for i in j["items"]), by_title)
    r = await c.get(f"/public/library/{fav['slug']}")
    check("old /public/library URL still works", r.status_code == 200 and r.json()["library"]["name"] == "Favourites")
    r = await c.get(f"/public/shelf/{lent['slug']}")
    check("private shelf is 404", r.status_code == 404)

    r = await c.get("/collection", headers=A)
    check("collection private by default",
          r.json() == {"visibility": "private", "is_public": False, "slug": None, "access": [], "book_count": 2}, r.text)
    r = await c.patch("/collection", json={"is_public": True}, headers=A)
    col = r.json()
    check("make collection public", col["is_public"] and col["slug"], r.text)
    r = await c.get(f"/public/collection/{col['slug']}")
    j = r.json()
    check("public collection lists all books", r.status_code == 200 and j["total"] == 2, r.text)
    check("public collection names owner + lists public shelves only",
          j["collection"]["name"] == "Smoke a's books" and [s["name"] for s in j["collection"]["shelves"]] == ["Favourites"],
          j.get("collection"))
    check("public collection hides private fields",
          not ({"rating", "personal_notes", "tags", "read_status"} & set(j["items"][0])))
    r = await c.get(f"/public/collection/{col['slug']}", params={"q": "hand typed"})
    check("public collection search", r.json()["total"] == 1, r.text)
    r = await c.get(f"/public/collection/{col['slug']}/meta")
    check("collection meta", r.json()["book_count"] == 2, r.text)
    r = await c.post("/collection/regenerate-link", headers=A)
    new_slug = r.json()["slug"]
    check("regenerate collection link", new_slug and new_slug != col["slug"])
    r = await c.get(f"/public/collection/{col['slug']}")
    check("old collection link dead", r.status_code == 404)
    r = await c.patch("/collection", json={"is_public": False}, headers=A)
    r = await c.get(f"/public/collection/{new_slug}")
    check("private collection is 404", r.status_code == 404)
    r = await c.get("/public/collection/not-a-real-slug-xyz")
    check("unknown collection is 404", r.status_code == 404)

    print("legacy endpoints")
    r = await c.get("/library", headers=A)
    check("GET /library", r.status_code == 200 and len(r.json()) == 2)
    r = await c.get(f"/librarybooks/{fav['id']}", headers=A)
    check("GET /librarybooks/{id}", r.status_code == 200 and r.json()["library"]["id"] == fav["id"], r.text)
    r = await c.get("/librarybooks/missing-libraries", params={"user_book_id": ub}, headers=A)
    check("missing-libraries", r.status_code == 200 and {m["id"] for m in r.json()["member_of"]} == {fav["id"], lent["id"]}, r.text)

    print("delete book")
    r = await c.request("DELETE", "/books", json={"user_book_ids": [ub]}, headers=A)
    check("delete book with all copies", r.status_code == 200)
    r = await c.get("/shelves", headers=A)
    # only the hand-typed book (2 copies on Favourites) remains
    check("shelves no longer hold it",
          {s["name"]: (s["book_count"], s["copy_count"]) for s in r.json()} == {"Favourites": (1, 2), "Lent out": (0, 0)}, r.text)


async def cleanup(c, headers, emails):
    for H in headers:
        r = await c.get("/books", params={"page_size": 60}, headers=H)
        ids = [i["user_book_id"] for i in r.json().get("items", [])]
        if ids:
            await c.request("DELETE", "/books", json={"user_book_ids": ids}, headers=H)
        for s in (await c.get("/shelves", headers=H)).json():
            await c.delete(f"/shelves/{s['id']}", headers=H)
    from app.db.mongodb import otp_codes_collection, otp_sends_collection, users_collection

    await otp_codes_collection.delete_many({"email": {"$in": emails}})
    await otp_sends_collection.delete_many({"email": {"$in": emails}})
    await users_collection.delete_many({"email": {"$in": emails}})
    print("cleanup done")


if __name__ == "__main__":
    asyncio.run(main())
