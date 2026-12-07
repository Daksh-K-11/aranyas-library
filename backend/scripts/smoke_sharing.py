"""End-to-end test of private / restricted / public sharing against a
running API.

    DB_NAME=<same db as the API> python scripts/smoke_sharing.py [base_url]

Creates throwaway users (smoke-*@example.com) and removes everything they
created at the end.
"""
import asyncio
import os
import secrets
import sys

import httpx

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


async def user(c, tag, verify=True):
    email = f"smoke-{tag}-{secrets.token_hex(4)}@example.com"
    await c.post("/auth/register", json={"email": email, "password": "Sm0ke-test-pass", "name": f"Smoke {tag}"})
    if not verify:
        return email, None
    await plant_code(email, "verify", "123456")
    r = await c.post("/auth/verify-email", json={"email": email, "code": "123456"})
    return email, {"Authorization": f"Bearer {r.json()['access_token']}"}


async def main():
    emails, heads = [], []
    async with httpx.AsyncClient(base_url=BASE, timeout=60) as c:
        try:
            email_a, A = await user(c, "owner")
            email_f, F = await user(c, "friend")
            email_s, S = await user(c, "stranger")
            await asyncio.sleep(1)
            email_u, _ = await user(c, "unverified", verify=False)
            emails += [email_a, email_f, email_s, email_u]
            heads += [A, F, S]
            await run(c, A, F, S, email_f, email_u)
        finally:
            await cleanup(c, heads, emails)
    print(f"\n{passed} passed, {failed} failed")
    sys.exit(1 if failed else 0)


async def run(c, A, F, S, email_f, email_u):
    print("shelf visibility")
    r = await c.post("/shelves", json={"name": "Book club", "visibility": "restricted"}, headers=A)
    shelf = r.json()["shelf"]
    check("create restricted shelf", r.status_code == 201 and shelf["visibility"] == "restricted" and not shelf["is_public"], r.text)
    r = await c.get("/isbn", params={"isbn": "9780451524935"}, headers=A)
    await c.post("/books", json={"book_id": r.json()["id"], "shelf_ids": [shelf["id"]], "personal_notes": "secret note"}, headers=A)

    url = f"/public/shelf/{shelf['slug']}"
    r = await c.get(url)
    check("anonymous -> 401 login_required", r.status_code == 401 and r.json()["code"] == "login_required", r.text)
    check("no-store on shared pages", "no-store" in r.headers.get("cache-control", ""), r.headers.get("cache-control"))
    r = await c.get(url, headers={"Authorization": "Bearer garbage"})
    check("bad token treated as anonymous", r.status_code == 401, r.text)
    r = await c.get(url, headers=F)
    check("not-yet-invited account -> 403 no_access", r.status_code == 403 and r.json()["code"] == "no_access", r.text)
    r = await c.get(url, headers=A)
    check("owner can view", r.status_code == 200 and r.json()["shelf"]["viewer"] == "owner", r.text)
    r = await c.get(f"{url}/meta")
    check("restricted name hidden from link previews", r.status_code == 404)

    print("invitations")
    r = await c.post(f"/shelves/{shelf['id']}/access", json={"email": "nobody-" + secrets.token_hex(4) + "@example.com"}, headers=A)
    check("unknown email rejected", r.status_code == 404, r.text)
    r = await c.post(f"/shelves/{shelf['id']}/access", json={"email": email_u}, headers=A)
    check("unverified account rejected", r.status_code == 404, r.text)
    r = await c.post(f"/shelves/{shelf['id']}/access", json={"email": "not-an-email"}, headers=A)
    check("invalid email rejected", r.status_code == 422)
    me = (await c.get("/auth/me", headers=A)).json()
    r = await c.post(f"/shelves/{shelf['id']}/access", json={"email": me["email"]}, headers=A)
    check("can't invite yourself", r.status_code == 400, r.text)
    r = await c.post(f"/shelves/{shelf['id']}/access", json={"email": email_f.upper()}, headers=A)
    j = r.json()
    check("invite friend (email case-insensitive)", r.status_code == 201 and [a["email"] for a in j["shelf"]["access"]] == [email_f], r.text)
    friend_id = j["shelf"]["access"][0]["user_id"]
    r = await c.post(f"/shelves/{shelf['id']}/access", json={"email": email_f}, headers=A)
    check("duplicate invite -> 409", r.status_code == 409)
    r = await c.post(f"/shelves/{shelf['id']}/access", json={"email": email_f}, headers=S)
    check("only the owner manages access", r.status_code == 404)

    r = await c.get(url, headers=F)
    j = r.json()
    check("invited friend can view", r.status_code == 200 and j["total"] == 1 and j["shelf"]["viewer"] == "member", r.text)
    leaked = {"rating", "personal_notes", "tags", "read_status", "user_book_id"} & set(j["items"][0])
    check("friend still can't see private notes", not leaked and "secret note" not in r.text, leaked)
    r = await c.get(url, headers=S)
    check("stranger still blocked", r.status_code == 403)
    r = await c.get("/shared", headers=F)
    check("friend sees it under shared-with-me", [s["slug"] for s in r.json()["shelves"]] == [shelf["slug"]] and r.json()["shelves"][0]["owner"] == "Smoke owner", r.text)
    r = await c.get("/shared", headers=S)
    check("stranger's shared list is empty", r.json() == {"shelves": [], "collections": []}, r.text)
    r = await c.get("/shelves", headers=F)
    check("friend doesn't own it", r.json() == [], r.text)
    r = await c.patch(f"/shelves/{shelf['id']}", json={"name": "Hacked"}, headers=F)
    check("friend can't edit it", r.status_code == 404)

    print("changing visibility")
    r = await c.patch(f"/shelves/{shelf['id']}", json={"visibility": "private"}, headers=A)
    check("make private (invite list kept)", r.json()["shelf"]["visibility"] == "private" and len(r.json()["shelf"]["access"]) == 1)
    r = await c.get(url, headers=F)
    check("private: friend gets 404", r.status_code == 404)
    r = await c.get("/shared", headers=F)
    check("private: gone from shared-with-me", r.json()["shelves"] == [])
    r = await c.patch(f"/shelves/{shelf['id']}", json={"visibility": "public"}, headers=A)
    r = await c.get(url)
    check("public: anyone can view", r.status_code == 200)
    r = await c.get(f"{url}/meta")
    check("public: link preview works", r.status_code == 200 and r.json()["name"] == "Book club")
    r = await c.patch(f"/library/{shelf['id']}", json={"is_public": False}, headers=A)
    check("old is_public=false -> private", r.json()["shelf"]["visibility"] == "private", r.text)
    await c.patch(f"/shelves/{shelf['id']}", json={"visibility": "restricted"}, headers=A)
    r = await c.delete(f"/shelves/{shelf['id']}/access/{friend_id}", headers=A)
    check("remove access", r.status_code == 200 and r.json()["shelf"]["access"] == [], r.text)
    r = await c.get(url, headers=F)
    check("removed friend is blocked again", r.status_code == 403)
    r = await c.get("/library", headers=A)
    check("old /library shows restricted as not public", r.json()[0]["is_public"] is False and r.json()[0]["visibility"] == "restricted")

    print("collection")
    await c.post(f"/shelves/{shelf['id']}/access", json={"email": email_f}, headers=A)
    r = await c.post("/shelves", json={"name": "Hidden", "visibility": "private"}, headers=A)
    r = await c.patch("/collection", json={"visibility": "restricted"}, headers=A)
    col = r.json()
    check("restrict collection", col["visibility"] == "restricted" and col["slug"] and not col["is_public"], r.text)
    curl = f"/public/collection/{col['slug']}"
    r = await c.get(curl)
    check("collection: anonymous -> 401", r.status_code == 401)
    r = await c.get(curl, headers=F)
    check("collection: friend not invited yet -> 403", r.status_code == 403)
    r = await c.post("/collection/access", json={"email": email_f}, headers=A)
    check("invite friend to collection", r.status_code == 201 and len(r.json()["access"]) == 1, r.text)
    r = await c.get(curl, headers=F)
    j = r.json()
    check("collection: friend can view", r.status_code == 200 and j["total"] == 1, r.text)
    check("collection lists only shelves the friend may open",
          [s["name"] for s in j["collection"]["shelves"]] == ["Book club"], j["collection"]["shelves"])
    r = await c.get(curl, headers=S)
    check("collection: stranger -> 403", r.status_code == 403)
    r = await c.get(f"{curl}/meta")
    check("collection: restricted meta hidden", r.status_code == 404)
    r = await c.get("/shared", headers=F)
    check("shared-with-me lists the collection", [x["slug"] for x in r.json()["collections"]] == [col["slug"]], r.text)
    friend = r.json()
    r = await c.delete(f"/collection/access/{friend_id}", headers=A)
    check("remove collection access", r.json()["access"] == [])
    r = await c.get(curl, headers=F)
    check("collection: removed friend blocked", r.status_code == 403)
    r = await c.patch("/collection", json={"is_public": True}, headers=A)
    check("old is_public flag still accepted", r.json()["visibility"] == "public")
    r = await c.get(curl)
    check("public collection: anonymous ok", r.status_code == 200)
    check("public collection hides private + restricted shelves from strangers",
          [s["name"] for s in r.json()["collection"]["shelves"]] == [], r.json()["collection"]["shelves"])
    _ = friend


async def cleanup(c, headers, emails):
    for H in headers:
        if not H:
            continue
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
