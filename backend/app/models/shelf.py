from typing import Annotated, Optional

from pydantic import AfterValidator, BaseModel, Field, model_validator

from app.models.common import IdList
from app.utils.text import clean_str


def _name(v: str) -> str:
    v = clean_str(v, 100)
    if not v:
        raise ValueError("Shelf name is required")
    return v


ShelfName = Annotated[str, Field(max_length=200), AfterValidator(_name)]


class ShelfCreate(BaseModel):
    name: ShelfName
    is_public: bool = False


class ShelfUpdate(BaseModel):
    name: Optional[ShelfName] = None
    is_public: Optional[bool] = None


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


class CollectionUpdate(BaseModel):
    is_public: bool
