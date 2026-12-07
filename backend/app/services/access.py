"""Who may open a shared shelf or collection.

Visibility is stored as ``visibility`` ("private" | "restricted" | "public").
Documents written before that field existed only have ``is_public``; they are
read as "public" or "private". Every write also keeps ``is_public`` equal to
``visibility == "public"``, so older code never shows a restricted page to
anyone (it reads it as private: fails closed).

"restricted" pages need a signed-in, verified account that the owner added to
the page's ``access`` list (stored as user ids, the email kept for display).
"""
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional

from fastapi import HTTPException
from fastapi.responses import JSONResponse

from app.db.mongodb import users_collection

MAX_ACCESS = 100


def visibility_of(doc: Optional[Dict[str, Any]]) -> str:
    doc = doc or {}
    v = doc.get("visibility")
    if v in ("private", "restricted", "public"):
        return v
    return "public" if doc.get("is_public") else "private"


def visibility_fields(visibility: str, prefix: str = "") -> Dict[str, Any]:
    """The fields to $set for a visibility change."""
    return {f"{prefix}visibility": visibility, f"{prefix}is_public": visibility == "public"}


def access_list(doc: Optional[Dict[str, Any]]) -> List[Dict[str, Any]]:
    return list((doc or {}).get("access") or [])


def serialize_access(doc: Optional[Dict[str, Any]]) -> List[Dict[str, Any]]:
    return [
        {"user_id": a["user_id"], "email": a.get("email"), "added_at": a.get("added_at")}
        for a in access_list(doc)
    ]


def check_view(owner_id: str, doc: Optional[Dict[str, Any]], viewer_id: Optional[str]) -> Optional[JSONResponse]:
    """None if the viewer may see the page, else the error response to send.

    * private / unknown -> 404 (indistinguishable from a bad link)
    * restricted, not signed in -> 401 login_required
    * restricted, signed in but not invited -> 403 no_access
    """
    v = visibility_of(doc)
    if v == "public" or (viewer_id is not None and viewer_id == owner_id):
        return None
    if v == "restricted":
        if viewer_id is None:
            return JSONResponse(
                status_code=401,
                content={"detail": "Sign in to view this page. It is shared with specific people only.",
                         "code": "login_required"},
            )
        if any(a.get("user_id") == viewer_id for a in access_list(doc)):
            return None
        return JSONResponse(
            status_code=403,
            content={"detail": "Your account doesn't have access to this page. Ask the owner to invite you.",
                     "code": "no_access"},
        )
    return JSONResponse(status_code=404, content={"detail": "Not found"})


async def resolve_invitee(email: str, owner_id: str, current: List[Dict[str, Any]]) -> Dict[str, Any]:
    """Find the verified account for ``email`` and build its access entry."""
    email = email.strip().lower()
    user = await users_collection.find_one({"email": email}, {"email": 1, "email_verified": 1})
    if not user or user.get("email_verified") is False:
        raise HTTPException(
            404,
            "No account uses that email yet. Ask them to sign up (and verify their email) first, then add them again.",
        )
    user_id = str(user["_id"])
    if user_id == owner_id:
        raise HTTPException(400, "That's your own account. You always have access.")
    if any(a.get("user_id") == user_id for a in current):
        raise HTTPException(409, "That account already has access.")
    if len(current) >= MAX_ACCESS:
        raise HTTPException(400, f"You can invite at most {MAX_ACCESS} accounts.")
    return {"user_id": user_id, "email": user["email"], "added_at": datetime.now(timezone.utc)}
