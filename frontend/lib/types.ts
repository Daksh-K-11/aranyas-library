export type ReadStatus = "unread" | "reading" | "completed"

export interface Book {
  id: string | null
  title: string
  subtitle?: string | null
  authors: string[]
  publisher?: string | null
  published_year?: number | null
  description?: string | null
  categories: string[]
  cover_url?: string | null
  isbn_13?: string | null
  isbn_10?: string | null
  source?: string | null
  sources?: string[]
  page_count?: number | null
  /** Typed in by hand: only its owner can see it. */
  is_private?: boolean
  /** From an ISBN lookup: the user's entry for this book, if they own it. */
  user_book_id?: string | null
  /** From an ISBN lookup: how many copies the user owns (0 = none). */
  owned_copies?: number
  /** Preset genres / tags the server suggests from the catalogue subjects. */
  suggested_genres?: string[]
  suggested_tags?: string[]
}

export type OverridableField =
  | "title"
  | "subtitle"
  | "authors"
  | "publisher"
  | "published_year"
  | "description"
  | "categories"
  | "cover_url"

export type BookOverrides = Partial<Pick<Book, OverridableField>>

/** One physical copy of a book. */
export interface BookCopy {
  id: string
  /** 1-based position, for "Copy 2" when there is no label. */
  number: number
  label?: string | null
  condition?: string | null
  notes?: string | null
  added_at?: string
  /** Only on a single book's detail: the shelves this copy is on. */
  shelf_ids?: string[]
}

export interface UserBook {
  user_book_id: string
  book_id: string
  book: Book
  genres: string[]
  tags: string[]
  rating: number | null
  read_status: ReadStatus
  personal_notes: string | null
  created_at?: string
  updated_at?: string
  added_at?: string | null
  has_overrides: boolean
  overrides: BookOverrides
  copies: BookCopy[]
  copy_count: number
  /** In a shelf listing: how many of the copies are on that shelf. */
  copies_here?: number | null
  /** Only on a single book's detail: every shelf any copy is on. */
  shelf_ids?: string[]
}

/**
 * private:    only you
 * restricted: you + the accounts you invite (they must sign in)
 * public:     anyone with the link
 */
export type Visibility = "private" | "restricted" | "public"

/** An account invited to a restricted shelf or collection. */
export interface AccessEntry {
  user_id: string
  email: string
  added_at?: string
}

export interface Shelf {
  id: string
  name: string
  visibility: Visibility
  /** Same as visibility === "public" (kept for older code). */
  is_public: boolean
  /** Accounts invited when visibility is "restricted". */
  access: AccessEntry[]
  is_default: boolean
  slug: string
  /** Distinct books on the shelf. */
  book_count: number
  /** Copies on the shelf (can be more than books). */
  copy_count: number
}

/** The public-link settings of "All my books". */
export interface CollectionLink {
  visibility: Visibility
  is_public: boolean
  slug: string | null
  access: AccessEntry[]
  book_count: number
}

export interface Paginated<T> {
  items: T[]
  page: number
  page_size: number
  total: number
  total_pages: number
}

export interface ShelfPage extends Paginated<UserBook> {
  shelf: Pick<Shelf, "id" | "name" | "is_public" | "is_default" | "slug">
}

export interface PublicBook {
  title: string
  subtitle?: string | null
  authors: string[]
  publisher?: string | null
  published_year?: number | null
  description?: string | null
  categories: string[]
  cover_url?: string | null
  isbn_13?: string | null
  genres: string[]
  /** Copies (on this shelf, or in the whole collection). */
  copies?: number
}

export interface PublicInfo {
  kind: "shelf" | "collection"
  name: string
  visibility?: Visibility
  /** Who is looking: the owner, an invited/signed-in account, or a visitor. */
  viewer?: "owner" | "member" | "anonymous"
  book_count: number
  genres: string[]
  updated_at?: string
  /** Collection pages only: the owner's other public shelves. */
  shelves?: { name: string; slug: string; book_count: number; visibility?: Visibility }[]
}

export interface PublicPage extends Paginated<PublicBook> {
  shelf?: PublicInfo
  collection?: PublicInfo
}

/** Pages other people shared with the signed-in account. */
export interface SharedWithMe {
  shelves: { name: string; slug: string; owner: string; book_count: number }[]
  collections: { name: string; slug: string; owner: string }[]
}

export interface SearchCandidate {
  title: string
  subtitle?: string | null
  authors: string[]
  publisher?: string | null
  published_year?: number | null
  description?: string | null
  categories: string[]
  cover_url?: string | null
  isbn_13?: string | null
  isbn_10?: string | null
  source: string
  suggested_genres?: string[]
  suggested_tags?: string[]
}

export interface UserFields {
  genres: string[]
  tags: string[]
  personal_notes: string | null
  rating: number | null
  read_status: ReadStatus
}

export interface CopyFields {
  label?: string | null
  condition?: string | null
  notes?: string | null
}

export interface ListParams {
  q?: string
  genre?: string
  read_status?: ReadStatus | ""
  min_rating?: number | ""
  page?: number
  page_size?: number
  sort?: string
  order?: "asc" | "desc"
}

export const EMPTY_USER_FIELDS: UserFields = {
  genres: [],
  tags: [],
  personal_notes: null,
  rating: null,
  read_status: "unread",
}

/** "Copy 2", or the label the user gave it. */
export function copyName(c: Pick<BookCopy, "label" | "number">): string {
  return c.label?.trim() || `Copy ${c.number}`
}
