import pytest
from pydantic import ValidationError

from app.models.shelf import CollectionUpdate, ShelfUpdate
from app.services.access import check_view, visibility_fields, visibility_of

OWNER, FRIEND, STRANGER = "a" * 24, "b" * 24, "c" * 24


def test_visibility_reads_old_documents():
    assert visibility_of({"is_public": True}) == "public"
    assert visibility_of({"is_public": False}) == "private"
    assert visibility_of({}) == "private"
    assert visibility_of(None) == "private"
    assert visibility_of({"visibility": "restricted", "is_public": False}) == "restricted"


def test_restricted_never_marked_public_for_old_code():
    assert visibility_fields("restricted") == {"visibility": "restricted", "is_public": False}
    assert visibility_fields("public", "collection.") == {"collection.visibility": "public", "collection.is_public": True}


@pytest.mark.parametrize(
    "doc, viewer, status",
    [
        ({"visibility": "public"}, None, None),
        ({"visibility": "public"}, STRANGER, None),
        ({"visibility": "private"}, None, 404),
        ({"visibility": "private"}, STRANGER, 404),
        ({"visibility": "private"}, OWNER, None),
        ({"visibility": "restricted", "access": [{"user_id": FRIEND}]}, None, 401),
        ({"visibility": "restricted", "access": [{"user_id": FRIEND}]}, STRANGER, 403),
        ({"visibility": "restricted", "access": [{"user_id": FRIEND}]}, FRIEND, None),
        ({"visibility": "restricted", "access": []}, OWNER, None),
        # an invite list does nothing while the page is private
        ({"visibility": "private", "access": [{"user_id": FRIEND}]}, FRIEND, 404),
    ],
)
def test_check_view(doc, viewer, status):
    res = check_view(OWNER, doc, viewer)
    assert (res.status_code if res is not None else None) == status


def test_visibility_input_accepts_old_flag():
    assert ShelfUpdate(is_public=True).resolved_visibility() == "public"
    assert ShelfUpdate(visibility="restricted", is_public=True).resolved_visibility() == "restricted"
    assert ShelfUpdate(name="x").resolved_visibility() is None
    with pytest.raises(ValidationError):
        CollectionUpdate()
    with pytest.raises(ValidationError):
        ShelfUpdate(visibility="friends")
