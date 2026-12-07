import { clearToken, getToken } from "@/lib/auth"
import type {
  Book,
  BookOverrides,
  CollectionLink,
  CopyFields,
  ListParams,
  Paginated,
  PublicPage,
  SearchCandidate,
  SharedWithMe,
  Shelf,
  ShelfPage,
  UserBook,
  UserFields,
  Visibility,
} from "@/lib/types"

export const API_BASE_URL = (process.env.NEXT_PUBLIC_API_BASE_URL || "http://localhost:8000").replace(/\/+$/, "")

export class ApiError extends Error {
  status: number
  data: any
  constructor(status: number, message: string, data?: any) {
    super(message)
    this.status = status
    this.data = data
  }
}

function messageFrom(data: any, status: number): string {
  const detail = data?.detail ?? data?.error
  if (typeof detail === "string") return detail
  if (Array.isArray(detail) && detail.length) {
    return detail
      .map((d: any) => {
        const loc = Array.isArray(d.loc) ? d.loc.filter((x: any) => x !== "body") : []
        const field = loc.length ? String(loc[loc.length - 1]).replace(/_/g, " ") : ""
        const msg = String(d.msg || "Invalid value").replace(/^Value error, /, "")
        return field ? `${field}: ${msg}` : msg
      })
      .join("; ")
  }
  if (status === 429) return "Too many requests. Please wait a moment and try again."
  if (status >= 500) return "The server had a problem. Please try again."
  return "Request failed"
}

type QueryValue = string | number | boolean | undefined | null
type FetchOptions = Omit<RequestInit, "body"> & {
  body?: unknown
  /** true: must be signed in. "optional": send the token if there is one
   * (pages that also work signed out); a 401 then just means "sign in". */
  auth?: boolean | "optional"
  query?: Record<string, QueryValue>
}

export async function apiFetch<T = unknown>(path: string, opts: FetchOptions = {}): Promise<T> {
  const { auth = true, query, body, headers, ...rest } = opts
  const url = new URL(API_BASE_URL + path)
  if (query) {
    for (const [k, v] of Object.entries(query)) {
      if (v !== undefined && v !== null && v !== "") url.searchParams.set(k, String(v))
    }
  }
  const h = new Headers(headers)
  if (auth === "optional") {
    const token = getToken()
    if (token) h.set("Authorization", `Bearer ${token}`)
  } else if (auth) {
    const token = getToken()
    if (!token) {
      handleUnauthorized()
      throw new ApiError(401, "Please sign in again")
    }
    h.set("Authorization", `Bearer ${token}`)
  }
  let payload: BodyInit | undefined
  if (body instanceof FormData) payload = body
  else if (body !== undefined) {
    h.set("Content-Type", "application/json")
    payload = JSON.stringify(body)
  }

  let res: Response
  try {
    res = await fetch(url.toString(), { ...rest, headers: h, body: payload })
  } catch (e) {
    if ((e as Error)?.name === "AbortError") throw e
    throw new ApiError(0, "Can't reach the server. Check your connection.")
  }

  const text = await res.text()
  let data: any = null
  if (text) {
    try {
      data = JSON.parse(text)
    } catch {
      data = text
    }
  }
  if (!res.ok) {
    if (res.status === 401 && auth === true) handleUnauthorized()
    throw new ApiError(res.status, messageFrom(data, res.status), data)
  }
  return data as T
}

function handleUnauthorized() {
  clearToken()
  if (typeof window !== "undefined" && window.location.pathname.startsWith("/dashboard")) {
    window.location.replace("/?expired=1")
  }
}

/** Resolve a stored cover URL into something an <img> can load. */
export function coverSrc(url?: string | null): string | null {
  if (!url) return null
  if (url.startsWith("/covers/")) return API_BASE_URL + url
  if (url.startsWith("http://")) return "https://" + url.slice(7)
  if (url.startsWith("https://") || url.startsWith("blob:") || url.startsWith("data:")) return url
  return null
}

export function errorMessage(e: unknown): string {
  if (e instanceof ApiError) return e.message
  if (e instanceof Error) return e.message
  return "Something went wrong"
}

/** Public page URLs (frontend routes). */
export function publicShelfUrl(slug: string) {
  return `${window.location.origin}/shelf/${slug}`
}
export function publicCollectionUrl(slug: string) {
  return `${window.location.origin}/collection/${slug}`
}

export type AddResult = {
  created: boolean
  copy_added: boolean
  added_to_shelves: number
  item: UserBook
  message: string
}
type UpdateBody = Partial<UserFields> & {
  overrides?: { [K in keyof BookOverrides]?: BookOverrides[K] | null }
  reset_overrides?: boolean
}

function listQuery(p: ListParams): Record<string, QueryValue> {
  return { ...p } as Record<string, QueryValue>
}

export const api = {
  login: (email: string, password: string) =>
    apiFetch<{ access_token: string }>("/auth/login", { method: "POST", body: { email, password }, auth: false }),
  register: (email: string, password: string, name?: string) =>
    apiFetch<{ message: string; email: string; resend_after: number }>("/auth/register", {
      method: "POST",
      body: { email, password, name: name || null },
      auth: false,
    }),
  verifyEmail: (email: string, code: string) =>
    apiFetch<{ access_token: string }>("/auth/verify-email", { method: "POST", body: { email, code }, auth: false }),
  resendVerification: (email: string) =>
    apiFetch<{ message: string; resend_after: number }>("/auth/resend-verification", {
      method: "POST",
      body: { email },
      auth: false,
    }),
  forgotPassword: (email: string) =>
    apiFetch<{ message: string; resend_after: number }>("/auth/forgot-password", {
      method: "POST",
      body: { email },
      auth: false,
    }),
  resetPassword: (email: string, code: string, new_password: string) =>
    apiFetch<{ access_token: string }>("/auth/reset-password", {
      method: "POST",
      body: { email, code, new_password },
      auth: false,
    }),
  me: () => apiFetch<{ id: string; email: string; name?: string | null }>("/auth/me"),

  // ---------------------------------------------------------------- books
  listBooks: (p: ListParams, signal?: AbortSignal) =>
    apiFetch<Paginated<UserBook>>("/books", { query: listQuery(p), signal }),
  facets: () => apiFetch<{ genres: string[]; tags: string[] }>("/books/facets"),
  getBook: (userBookId: string) => apiFetch<UserBook>(`/books/${userBookId}`),

  lookupIsbn: (isbn: string) => apiFetch<Book>("/isbn", { query: { isbn } }),
  searchBooks: (q: string) => apiFetch<{ items: SearchCandidate[] }>("/isbn/search", { query: { q } }),

  /** Add a catalogue book. If it's already owned, `addCopy` adds another physical copy. */
  addBook: (
    bookId: string,
    fields: UserFields,
    shelfIds: string[],
    opts: { addCopy?: boolean; copy?: CopyFields } = {},
  ) =>
    apiFetch<AddResult>("/books", {
      method: "POST",
      body: {
        book_id: bookId,
        ...fields,
        shelf_ids: shelfIds,
        add_copy: !!opts.addCopy,
        copy_info: opts.copy ?? null,
      },
    }),
  addManualBook: (data: Record<string, unknown>, cover?: Blob | null) => {
    const fd = new FormData()
    fd.set("data", JSON.stringify(data))
    if (cover) fd.set("cover", cover, cover.type === "image/jpeg" ? "cover.jpg" : "cover.webp")
    return apiFetch<AddResult>("/books/manual", { method: "POST", body: fd })
  },
  updateBook: (userBookId: string, body: UpdateBody) =>
    apiFetch<UserBook>(`/books/${userBookId}`, { method: "PATCH", body }),
  deleteBooks: (ids: string[]) => apiFetch("/books", { method: "DELETE", body: { user_book_ids: ids } }),
  uploadCover: (file: Blob) => {
    const fd = new FormData()
    fd.set("file", file, file.type === "image/jpeg" ? "cover.jpg" : "cover.webp")
    return apiFetch<{ cover_url: string }>("/covers", { method: "POST", body: fd })
  },

  // ---------------------------------------------------------------- copies
  addCopy: (userBookId: string, body: CopyFields & { shelf_ids?: string[] }) =>
    apiFetch<UserBook>(`/books/${userBookId}/copies`, { method: "POST", body }),
  editCopy: (userBookId: string, copyId: string, body: CopyFields) =>
    apiFetch<UserBook>(`/books/${userBookId}/copies/${copyId}`, { method: "PATCH", body }),
  setCopyShelves: (userBookId: string, copyId: string, shelfIds: string[]) =>
    apiFetch<UserBook>(`/books/${userBookId}/copies/${copyId}/shelves`, {
      method: "PUT",
      body: { shelf_ids: shelfIds },
    }),
  deleteCopy: (userBookId: string, copyId: string) =>
    apiFetch<UserBook>(`/books/${userBookId}/copies/${copyId}`, { method: "DELETE" }),

  // --------------------------------------------------------------- shelves
  shelves: () => apiFetch<Shelf[]>("/shelves"),
  createShelf: (name: string, visibility: Visibility) =>
    apiFetch<{ shelf: Shelf }>("/shelves", { method: "POST", body: { name, visibility } }),
  updateShelf: (id: string, body: { name?: string; visibility?: Visibility }) =>
    apiFetch<{ shelf: Shelf }>(`/shelves/${id}`, { method: "PATCH", body }),
  /** Invite an existing account (by email) to a restricted shelf. */
  addShelfAccess: (id: string, email: string) =>
    apiFetch<{ shelf: Shelf; message: string }>(`/shelves/${id}/access`, { method: "POST", body: { email } }),
  removeShelfAccess: (id: string, userId: string) =>
    apiFetch<{ shelf: Shelf }>(`/shelves/${id}/access/${userId}`, { method: "DELETE" }),
  regenerateShelfLink: (id: string) => apiFetch<{ shelf: Shelf }>(`/shelves/${id}/regenerate-link`, { method: "POST" }),
  deleteShelf: (id: string) => apiFetch(`/shelves/${id}`, { method: "DELETE" }),
  listShelfBooks: (shelfId: string, p: ListParams, signal?: AbortSignal) =>
    apiFetch<ShelfPage>(`/shelves/${shelfId}/books`, { query: listQuery(p), signal }),
  /** Take every copy of these books off the shelf. */
  removeFromShelf: (shelfId: string, userBookIds: string[]) =>
    apiFetch(`/shelves/${shelfId}/books`, { method: "DELETE", body: { user_book_ids: userBookIds } }),

  // ------------------------------------------- public link for all books
  collection: () => apiFetch<CollectionLink>("/collection"),
  updateCollection: (visibility: Visibility) =>
    apiFetch<CollectionLink>("/collection", { method: "PATCH", body: { visibility } }),
  regenerateCollectionLink: () => apiFetch<CollectionLink>("/collection/regenerate-link", { method: "POST" }),
  addCollectionAccess: (email: string) =>
    apiFetch<CollectionLink>("/collection/access", { method: "POST", body: { email } }),
  removeCollectionAccess: (userId: string) =>
    apiFetch<CollectionLink>(`/collection/access/${userId}`, { method: "DELETE" }),

  /** Shelves / collections other people shared with me. */
  sharedWithMe: () => apiFetch<SharedWithMe>("/shared"),

  // ---------------------------------------------------------------- public
  publicShelf: (slug: string, p: ListParams, signal?: AbortSignal) =>
    apiFetch<PublicPage>(`/public/shelf/${encodeURIComponent(slug)}`, { query: listQuery(p), auth: "optional", signal }),
  publicCollection: (slug: string, p: ListParams, signal?: AbortSignal) =>
    apiFetch<PublicPage>(`/public/collection/${encodeURIComponent(slug)}`, {
      query: listQuery(p),
      auth: "optional",
      signal,
    }),
}
