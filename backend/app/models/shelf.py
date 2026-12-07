from typing import Annotated, Literal, Optional

from pydantic import AfterValidator, BaseModel, EmailStr, Field, model_validator

from app.models.common import IdList
from app.utils.text import clean_str

# private:    only the owner
# restricted: the owner plus the accounts they invite (sign-in required)
# public:     anyone with the link
Visibility = Literal["private", "restricted", "public"]


def _name(v: str) -> str:
    v = clean_str(v, 100)
    if not v:
        raise ValueError("Shelf name is required")
    return v


ShelfName = Annotated[str, Field(max_length=200), AfterValidator(_name)]


class _VisibilityIn(BaseModel):
    """Accepts ``visibility`` or the older boolean ``is_public``."""

    visibility: Optional[Visibility] = None
    is_public: Optional[bool] = None

    def resolved_visibility(self) -> Optional[str]:
        if self.visibility is not None:
            return self.visibility
        if self.is_public is not None:
            return "public" if self.is_public else "private"
        return None


class ShelfCreate(_VisibilityIn):
    name: ShelfName


class ShelfUpdate(_VisibilityIn):
    name: Optional[ShelfName] = None


class ShelfBooksChange(BaseModel):
    """Put books on / take books off a shelf.

    ``user_book_ids`` act on whole books (adding puts the first copy on the
    shelf if none of its copies is there yet; removing takes every copy off).
    ``copy_ids`` act on specific copies.
    """

    user_book_ids: IdList = []
    copy_ids: IdList = []

    @model_validator(mode="after")
    def _one_required(self):
        if not self.user_book_ids and not self.copy_ids:
            raise ValueError("Give user_book_ids or copy_ids")
        return self


class CollectionUpdate(_VisibilityIn):
    @model_validator(mode="after")
    def _one_required(self):
        if self.resolved_visibility() is None:
            raise ValueError("Give visibility")
        return self


class AccessAdd(BaseModel):
    """Invite an existing account by its email address."""

    email: EmailStr
