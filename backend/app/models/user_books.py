from typing import Annotated, List, Literal, Optional

from pydantic import AfterValidator, BaseModel, Field, model_validator

from app.models.common import AuthorList, CategoryList, GenreList, IdList, OptText, Rating, TagList, clean_title

ReadStatus = Literal["unread", "reading", "completed"]

MAX_COPIES = 50


class UserBookFields(BaseModel):
    genres: GenreList = []
    tags: TagList = []
    personal_notes: OptText(5000) = None
    rating: Rating = None
    read_status: ReadStatus = "unread"


class CopyFields(BaseModel):
    """One physical copy of a book the user owns."""

    label: OptText(60) = None        # e.g. "Hardcover", "Signed", "Lent to Sam"
    condition: OptText(40) = None    # e.g. "New", "Good", "Worn"
    notes: OptText(500) = None


class CopyCreate(CopyFields):
    shelf_ids: IdList = []


class CopyShelves(BaseModel):
    shelf_ids: IdList = []


class _ShelfIds(BaseModel):
    """Accepts ``shelf_ids`` and the old name ``library_ids``."""

    shelf_ids: IdList = []
    library_ids: IdList = []

    @model_validator(mode="after")
    def _merge(self):
        merged = list(dict.fromkeys([*self.shelf_ids, *self.library_ids]))
        self.shelf_ids = merged[:100]
        self.library_ids = []
        return self


class UserBookCreate(UserBookFields, _ShelfIds):
    book_id: str = Field(min_length=24, max_length=24)
    # When the user already owns this book: True adds another copy, False
    # (old clients) just puts the existing copy on the given shelves.
    add_copy: bool = False
    copy_info: Optional[CopyFields] = None


class LegacyUserBookCreate(UserBookFields, _ShelfIds):
    """Body of the old POST /books/{isbn} route."""


def _cover(v: Optional[str]) -> Optional[str]:
    if v is None or v == "":
        return None
    if v.startswith("https://") or v.startswith("/covers/"):
        return v
    raise ValueError("Cover must be an https URL or an uploaded cover")


class BookOverrides(BaseModel):
    title: Optional[Annotated[str, Field(max_length=400), AfterValidator(clean_title)]] = None
    subtitle: OptText(300) = None
    authors: Optional[AuthorList] = None
    publisher: OptText(200) = None
    published_year: Optional[int] = Field(default=None, ge=0, le=2100)
    description: OptText(8000) = None
    categories: Optional[CategoryList] = None
    cover_url: Optional[Annotated[str, Field(max_length=1000), AfterValidator(_cover)]] = None


class UserBookUpdate(BaseModel):
    genres: Optional[GenreList] = None
    tags: Optional[TagList] = None
    personal_notes: OptText(5000) = None
    rating: Rating = None
    read_status: Optional[ReadStatus] = None
    overrides: Optional[BookOverrides] = None
    reset_overrides: bool = False


class UserBooksDelete(BaseModel):
    user_book_ids: IdList = Field(min_length=1)
