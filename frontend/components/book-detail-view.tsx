"use client"

import * as React from "react"
import { Copy, Edit2, Loader2, Lock, PenLine, RotateCcw, Save, Trash2, X } from "lucide-react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { ResponsiveModal } from "@/components/responsive-modal"
import { BookCover } from "@/components/book-cover"
import { BookCopies } from "@/components/book-copies"
import { StarRating } from "@/components/star-rating"
import { StatusBadge } from "@/components/status"
import { UserFieldsForm } from "@/components/add-book/user-fields-form"
import { BookMetaForm, metaProblem, type BookMeta } from "@/components/add-book/book-meta-form"
import { EMPTY_COVER, type CoverValue } from "@/components/add-book/cover-picker"
import { api, errorMessage } from "@/lib/api"
import type { Shelf, UserBook, UserFields } from "@/lib/types"

interface BookDetailViewProps {
  book: UserBook | null
  onClose: () => void
  /** The shelf being viewed, if any. */
  shelfId: string | null
  shelves: Shelf[]
  facets: { genres: string[]; tags: string[] }
  onChanged: (book: UserBook) => void
  onRemoved: (userBookId: string, scope: "shelf" | "everywhere") => void
}

function toMeta(b: UserBook["book"]): BookMeta {
  return {
    title: b.title ?? "",
    subtitle: b.subtitle ?? "",
    authors: b.authors ?? [],
    isbn: b.isbn_13 ?? "",
    publisher: b.publisher ?? "",
    published_year: b.published_year ? String(b.published_year) : "",
    description: b.description ?? "",
  }
}

function toFields(b: UserBook): UserFields {
  return {
    genres: b.genres,
    tags: b.tags,
    personal_notes: b.personal_notes,
    rating: b.rating,
    read_status: b.read_status,
  }
}

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)

export function BookDetailView({ book, onClose, shelfId, shelves, facets, onChanged, onRemoved }: BookDetailViewProps) {
  const [editing, setEditing] = React.useState(false)
  const [saving, setSaving] = React.useState(false)
  const [fields, setFields] = React.useState<UserFields | null>(null)
  const [meta, setMeta] = React.useState<BookMeta | null>(null)
  const [cover, setCover] = React.useState<CoverValue>(EMPTY_COVER)
  const [error, setError] = React.useState<string | null>(null)
  const [confirmDelete, setConfirmDelete] = React.useState(false)
  const [deleting, setDeleting] = React.useState<"shelf" | "everywhere" | null>(null)
  // The full record (with each copy's shelves), fetched when the view opens.
  const [detail, setDetail] = React.useState<UserBook | null>(null)

  const currentId = book?.user_book_id
  React.useEffect(() => {
    setEditing(false)
    setError(null)
    setDetail(null)
    if (!currentId) return
    let cancelled = false
    api
      .getBook(currentId)
      .then((d) => !cancelled && setDetail(d))
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [currentId])

  if (!book) return null
  const current = detail ?? book
  const b = current.book

  const applyUpdate = (updated: UserBook) => {
    setDetail(updated)
    onChanged(updated)
    // On a shelf page, a book with no copy left on that shelf disappears from it.
    if (shelfId && updated.shelf_ids && !updated.shelf_ids.includes(shelfId)) {
      onRemoved(updated.user_book_id, "shelf")
    }
  }

  const startEdit = () => {
    setFields(toFields(current))
    setMeta(toMeta(b))
    setCover({ ...EMPTY_COVER, url: b.cover_url ?? null })
    setError(null)
    setEditing(true)
  }

  const save = async () => {
    if (!fields || !meta) return
    const problem = metaProblem(meta, false)
    if (problem) {
      setError(problem)
      return
    }
    setSaving(true)
    setError(null)
    try {
      const overrides: Record<string, unknown> = {}
      const original = toMeta(b)
      const year = meta.published_year.trim() ? Number(meta.published_year) : null
      const next = {
        title: meta.title.trim(),
        subtitle: meta.subtitle.trim() || null,
        authors: meta.authors,
        publisher: meta.publisher.trim() || null,
        published_year: year,
        description: meta.description.trim() || null,
      }
      const prev = {
        title: original.title,
        subtitle: original.subtitle || null,
        authors: original.authors,
        publisher: original.publisher || null,
        published_year: original.published_year ? Number(original.published_year) : null,
        description: original.description || null,
      }
      for (const k of Object.keys(next) as (keyof typeof next)[]) {
        if (!same(next[k], prev[k])) overrides[k] = next[k]
      }
      if (cover.blob) {
        const { cover_url } = await api.uploadCover(cover.blob)
        overrides.cover_url = cover_url
      } else if (!cover.url && b.cover_url) {
        overrides.cover_url = null
      }

      const body: Parameters<typeof api.updateBook>[1] = {}
      const orig = toFields(current)
      for (const k of Object.keys(fields) as (keyof UserFields)[]) {
        if (!same(fields[k], orig[k])) (body as Record<string, unknown>)[k] = fields[k]
      }
      if (Object.keys(overrides).length) body.overrides = overrides
      if (!Object.keys(body).length) {
        setEditing(false)
        return
      }
      const updated = await api.updateBook(book.user_book_id, body)
      applyUpdate(updated)
      toast.success("Saved")
      setEditing(false)
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setSaving(false)
    }
  }

  const resetOverrides = async () => {
    setSaving(true)
    try {
      const updated = await api.updateBook(book.user_book_id, { reset_overrides: true })
      applyUpdate(updated)
      toast.success("Restored the catalogue details")
      setEditing(false)
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setSaving(false)
    }
  }

  const remove = async (scope: "shelf" | "everywhere") => {
    setDeleting(scope)
    try {
      if (scope === "shelf" && shelfId) await api.removeFromShelf(shelfId, [book.user_book_id])
      else await api.deleteBooks([book.user_book_id])
      toast.success(scope === "shelf" ? "Taken off this shelf" : "Book deleted")
      setConfirmDelete(false)
      onRemoved(book.user_book_id, scope)
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setDeleting(null)
    }
  }

  const copies = current.copy_count ?? 1

  const footer = editing ? (
    <div className="flex flex-col gap-2">
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" onClick={() => setEditing(false)} disabled={saving}>
          <X className="size-4" /> Cancel
        </Button>
        {current.has_overrides ? (
          <Button variant="ghost" onClick={resetOverrides} disabled={saving} className="text-muted-foreground">
            <RotateCcw className="size-4" /> <span className="hidden sm:inline">Restore catalogue details</span>
            <span className="sm:hidden">Restore</span>
          </Button>
        ) : null}
        <Button onClick={save} disabled={saving} className="ml-auto">
          {saving ? <Loader2 className="size-4 animate-spin" /> : <Save className="size-4" />} Save
        </Button>
      </div>
    </div>
  ) : (
    <div className="flex flex-wrap gap-2">
      <Button variant="outline" onClick={() => setConfirmDelete(true)} className="text-destructive hover:text-destructive">
        <Trash2 className="size-4" /> {shelfId ? "Remove" : "Delete"}
      </Button>
      <Button onClick={startEdit} className="ml-auto">
        <Edit2 className="size-4" /> Edit
      </Button>
    </div>
  )

  return (
    <>
      <ResponsiveModal
        open
        onOpenChange={(o) => !o && !saving && onClose()}
        title={editing ? "Edit book" : b.title}
        description={editing ? "Changes to book details are saved for you only." : b.authors.join(", ") || undefined}
        footer={footer}
        dismissible={!editing && !saving}
        size="lg"
      >
        {editing && fields && meta ? (
          <div className="grid gap-8">
            <section className="grid gap-5">
              <h4 className="text-sm font-semibold uppercase tracking-wider text-muted-foreground">Your notes & rating</h4>
              <UserFieldsForm
                value={fields}
                onChange={setFields}
                genreSuggestions={facets.genres}
                tagSuggestions={facets.tags}
                featured={{ genres: b.suggested_genres ?? [], tags: b.suggested_tags ?? [] }}
              />
            </section>
            <section className="grid gap-5 border-t pt-6">
              <div>
                <h4 className="text-sm font-semibold uppercase tracking-wider text-muted-foreground">Book details</h4>
                <p className="mt-1 text-xs text-muted-foreground">
                  {b.is_private
                    ? "You entered this book yourself, so it is private to you."
                    : "Your changes, including a new cover, are saved for you only. The shared catalogue and other readers are not affected."}
                </p>
              </div>
              <BookMetaForm value={meta} onChange={setMeta} cover={cover} onCoverChange={setCover} showIsbn={false} />
            </section>
          </div>
        ) : (
          <div className="grid gap-6">
            <div className="grid gap-5 sm:grid-cols-[10rem_1fr] sm:gap-6">
              <BookCover url={b.cover_url} title={b.title} className="mx-auto w-36 sm:mx-0 sm:w-40" eager />
              <div className="min-w-0 space-y-4">
                <div>
                  {b.subtitle ? <p className="text-muted-foreground">{b.subtitle}</p> : null}
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <StatusBadge status={current.read_status} />
                    {current.rating ? (
                      <StarRating value={current.rating} size="md" showValue />
                    ) : (
                      <span className="text-xs text-muted-foreground">Not rated</span>
                    )}
                    {copies > 1 ? (
                      <span className="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-[11px] text-muted-foreground">
                        <Copy className="size-3" /> {copies} copies
                      </span>
                    ) : null}
                    {b.is_private ? (
                      <span className="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-[11px] text-muted-foreground">
                        <Lock className="size-3" /> Private book
                      </span>
                    ) : null}
                    {current.has_overrides ? (
                      <span className="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-[11px] text-muted-foreground">
                        <PenLine className="size-3" /> Edited for you
                      </span>
                    ) : null}
                  </div>
                </div>
                <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-sm sm:grid-cols-3">
                  <Meta label="Publisher" value={b.publisher} />
                  <Meta label="Published" value={b.published_year} />
                  <Meta label="Pages" value={b.page_count} />
                  <Meta label="ISBN" value={b.isbn_13 ?? b.isbn_10} mono />
                </dl>
                {current.genres.length || current.tags.length ? (
                  <div className="flex flex-wrap gap-1.5">
                    {current.genres.map((g) => (
                      <span key={g} className="rounded-full bg-secondary px-2.5 py-0.5 text-xs text-secondary-foreground">
                        {g}
                      </span>
                    ))}
                    {current.tags.map((t) => (
                      <span key={t} className="rounded-full border px-2.5 py-0.5 text-xs text-muted-foreground">
                        #{t}
                      </span>
                    ))}
                  </div>
                ) : null}
              </div>
            </div>

            {b.description ? (
              <section>
                <h4 className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">About this book</h4>
                <p className="whitespace-pre-line text-sm leading-relaxed">{b.description}</p>
              </section>
            ) : null}

            {current.personal_notes ? (
              <section className="rounded-xl border bg-muted/40 p-4">
                <h4 className="mb-1.5 text-xs font-semibold uppercase tracking-wider text-muted-foreground">Your notes</h4>
                <p className="whitespace-pre-line text-sm italic leading-relaxed">{current.personal_notes}</p>
              </section>
            ) : null}

            {detail ? (
              <BookCopies book={detail} shelves={shelves} onChanged={applyUpdate} />
            ) : (
              <div className="grid gap-2">
                <div className="h-3 w-24 animate-pulse rounded bg-muted" />
                <div className="h-8 w-56 animate-pulse rounded-full bg-muted" />
              </div>
            )}
          </div>
        )}
      </ResponsiveModal>

      <AlertDialog open={confirmDelete} onOpenChange={(o) => !deleting && setConfirmDelete(o)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{shelfId ? "Remove this book?" : "Delete this book?"}</AlertDialogTitle>
            <AlertDialogDescription>
              {shelfId
                ? `Take ${copies > 1 ? "all its copies" : "it"} off this shelf only, or delete the book from your collection completely, including every shelf and your notes.`
                : `This removes the book${copies > 1 ? ` and all ${copies} copies` : ""}, your notes and rating from your collection and from every shelf. This cannot be undone.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className="gap-2">
            <AlertDialogCancel disabled={!!deleting}>Cancel</AlertDialogCancel>
            {shelfId ? (
              <Button variant="outline" onClick={() => remove("shelf")} disabled={!!deleting}>
                {deleting === "shelf" && <Loader2 className="size-4 animate-spin" />} Take off shelf
              </Button>
            ) : null}
            <Button variant="destructive" onClick={() => remove("everywhere")} disabled={!!deleting}>
              {deleting === "everywhere" && <Loader2 className="size-4 animate-spin" />} Delete everywhere
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}

function Meta({ label, value, mono }: { label: string; value?: string | number | null; mono?: boolean }) {
  if (value === null || value === undefined || value === "") return null
  return (
    <div className="min-w-0">
      <dt className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">{label}</dt>
      <dd className={mono ? "truncate font-mono text-xs" : "truncate"}>{value}</dd>
    </div>
  )
}
