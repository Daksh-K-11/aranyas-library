"use client"

import * as React from "react"
import {
  ArrowLeft,
  Barcode,
  BookPlus,
  CheckCircle2,
  CopyPlus,
  Keyboard,
  Loader2,
  PenLine,
  ScanLine,
  Search,
  SearchX,
} from "lucide-react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { ResponsiveModal } from "@/components/responsive-modal"
import { BookCover } from "@/components/book-cover"
import { BarcodeScanner } from "@/components/add-book/barcode-scanner"
import { ShelfPicker, UserFieldsForm } from "@/components/add-book/user-fields-form"
import { BookMetaForm, EMPTY_META, metaProblem, metaToPayload, type BookMeta } from "@/components/add-book/book-meta-form"
import { EMPTY_COVER, type CoverValue } from "@/components/add-book/cover-picker"
import { ApiError, api, errorMessage, type AddResult } from "@/lib/api"
import { cleanIsbn, isbnProblem } from "@/lib/isbn"
import { EMPTY_USER_FIELDS, type Book, type SearchCandidate, type Shelf, type UserBook, type UserFields } from "@/lib/types"

type Step = "find" | "notfound" | "review" | "manual"

const sameList = (a: string[], b: string[]) =>
  a.length === b.length && a.every((v, i) => v.toLowerCase() === b[i]?.toLowerCase())

const SOURCE_LABEL: Record<string, string> = {
  google_books: "Google Books",
  open_library: "Open Library",
  open_library_search: "Open Library",
  library_of_congress: "Library of Congress",
}

interface AddBookModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  shelves: Shelf[]
  activeShelfId: string | null
  facets: { genres: string[]; tags: string[] }
  onAdded: (item: UserBook) => void
}

export function AddBookModal({ open, onOpenChange, shelves, activeShelfId, facets, onAdded }: AddBookModalProps) {
  const [step, setStep] = React.useState<Step>("find")
  const [tab, setTab] = React.useState<"scan" | "search" | "isbn">("scan")
  const [isbn, setIsbn] = React.useState("")
  const [isbnError, setIsbnError] = React.useState<string | null>(null)
  const [looking, setLooking] = React.useState(false)
  const [found, setFound] = React.useState<Book | null>(null)
  const [notFound, setNotFound] = React.useState<{ isbn: string; sources: string[] } | null>(null)

  const [query, setQuery] = React.useState("")
  const [searching, setSearching] = React.useState(false)
  const [candidates, setCandidates] = React.useState<SearchCandidate[] | null>(null)
  const [picking, setPicking] = React.useState<number | null>(null)

  const [meta, setMeta] = React.useState<BookMeta>(EMPTY_META)
  const [cover, setCover] = React.useState<CoverValue>(EMPTY_COVER)
  const [fields, setFields] = React.useState<UserFields>(EMPTY_USER_FIELDS)
  const [shelfIds, setShelfIds] = React.useState<string[]>([])
  const [copyLabel, setCopyLabel] = React.useState("")
  const [saving, setSaving] = React.useState(false)
  const [formError, setFormError] = React.useState<string | null>(null)
  // Genres we pre-filled from catalogue subjects, and which catalogue they came from.
  const [auto, setAuto] = React.useState<{ genres: string[]; from: string } | null>(null)

  const reset = React.useCallback(() => {
    setStep("find")
    setTab("scan")
    setIsbn("")
    setIsbnError(null)
    setFound(null)
    setNotFound(null)
    setQuery("")
    setCandidates(null)
    setMeta(EMPTY_META)
    setCover(EMPTY_COVER)
    setFields(EMPTY_USER_FIELDS)
    setCopyLabel("")
    setAuto(null)
    setSuggested(undefined)
    setFormError(null)
    setShelfIds(activeShelfId ? [activeShelfId] : [])
  }, [activeShelfId])

  React.useEffect(() => {
    if (open) reset()
  }, [open, reset])

  // ------------------------------------------------------------ auto-fill
  // Pre-fill genres from the book's catalogue subjects. Genres the user has
  // edited are left alone; only our own earlier guess gets replaced.
  const applySuggested = (suggested: string[] | undefined, from: string) => {
    // Keep the user's spelling when they already use one of these genres.
    const own = new Map(facets.genres.map((g) => [g.toLowerCase(), g]))
    const genres = (suggested ?? []).map((g) => own.get(g.toLowerCase()) ?? g)
    const previous = auto?.genres ?? []
    setFields((f) => (f.genres.length === 0 || sameList(f.genres, previous) ? { ...f, genres } : f))
    setAuto(genres.length ? { genres, from } : null)
  }

  const sourceName = (b: Book) =>
    b.is_private ? "your own entry" : (SOURCE_LABEL[b.sources?.[0] ?? ""] ?? "the catalogue")

  // Suggestions for this book, worked out by the server from its catalogue subjects.
  const [suggested, setSuggested] = React.useState<{ genres: string[]; tags: string[] } | undefined>()
  const featured = step === "review" || step === "manual" ? suggested : undefined
  const autoFrom = auto && sameList(fields.genres, auto.genres) ? auto.from : null

  const takeSuggestions = (s: { suggested_genres?: string[]; suggested_tags?: string[] }, from: string) => {
    setSuggested({ genres: s.suggested_genres ?? [], tags: s.suggested_tags ?? [] })
    applySuggested(s.suggested_genres, from)
  }

  // ------------------------------------------------------------ lookup
  const lookup = async (raw: string) => {
    const problem = isbnProblem(raw)
    if (problem) {
      setIsbnError(problem)
      return
    }
    const clean = cleanIsbn(raw)
    setIsbn(clean)
    setIsbnError(null)
    setLooking(true)
    try {
      const book = await api.lookupIsbn(clean)
      setFound(book)
      takeSuggestions(book, sourceName(book))
      setStep("review")
    } catch (e) {
      if (e instanceof ApiError && e.status === 404 && e.data?.manual_allowed) {
        setNotFound({ isbn: clean, sources: e.data.checked_sources ?? [] })
        setStep("notfound")
      } else {
        setIsbnError(errorMessage(e))
        if (tab === "scan") setTab("isbn")
      }
    } finally {
      setLooking(false)
    }
  }

  const search = async (e?: React.FormEvent) => {
    e?.preventDefault()
    if (query.trim().length < 2) return
    setSearching(true)
    try {
      const { items } = await api.searchBooks(query.trim())
      setCandidates(items)
    } catch (err) {
      toast.error(errorMessage(err))
    } finally {
      setSearching(false)
    }
  }

  const pickCandidate = async (c: SearchCandidate, i: number) => {
    if (c.isbn_13) {
      setPicking(i)
      try {
        const book = await api.lookupIsbn(c.isbn_13)
        setFound(book)
        takeSuggestions(book, sourceName(book))
        setStep("review")
        return
      } catch (e) {
        if (!(e instanceof ApiError && e.status === 404)) {
          toast.error(errorMessage(e))
          return
        }
      } finally {
        setPicking(null)
      }
    }
    startManual({
      title: c.title,
      subtitle: c.subtitle ?? "",
      authors: c.authors,
      isbn: c.isbn_13 ?? "",
      publisher: c.publisher ?? "",
      published_year: c.published_year ? String(c.published_year) : "",
      description: c.description ?? "",
    }, c.cover_url ?? null)
    takeSuggestions(c, SOURCE_LABEL[c.source] ?? "the catalogue")
  }

  const startManual = (prefill?: Partial<BookMeta>, coverUrl: string | null = null) => {
    setMeta({ ...EMPTY_META, ...prefill })
    setCover({ ...EMPTY_COVER, url: coverUrl })
    setFormError(null)
    setStep("manual")
  }

  // ------------------------------------------------------------ save
  const finish = (res: AddResult) => {
    if (res.created) toast.success(`Added “${res.item.book.title}”`)
    else if (res.copy_added) toast.success(`Added another copy of “${res.item.book.title}”. You now have ${res.item.copy_count}.`)
    else if (res.added_to_shelves) toast.success("Already in your books. Put it on the selected shelves.")
    else toast.info("This book is already in your collection.")
    onAdded(res.item)
    onOpenChange(false)
  }

  const owned = (found?.owned_copies ?? 0) > 0 || !!found?.user_book_id

  const saveFound = async () => {
    if (!found?.id) return
    setSaving(true)
    try {
      const copy = copyLabel.trim() ? { label: copyLabel.trim() } : undefined
      finish(await api.addBook(found.id, fields, shelfIds, { addCopy: owned, copy }))
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setSaving(false)
    }
  }

  const saveManual = async () => {
    const problem = metaProblem(meta, true)
    if (problem) {
      setFormError(problem)
      return
    }
    setFormError(null)
    setSaving(true)
    try {
      const payload = {
        ...metaToPayload(meta),
        cover_url: !cover.blob && cover.url?.startsWith("https://") ? cover.url : null,
        ...fields,
        shelf_ids: shelfIds,
        copy_info: copyLabel.trim() ? { label: copyLabel.trim() } : null,
      }
      finish(await api.addManualBook(payload, cover.blob))
    } catch (e) {
      setFormError(errorMessage(e))
    } finally {
      setSaving(false)
    }
  }

  // ------------------------------------------------------------ render
  const back = () => {
    setFormError(null)
    setStep("find")
  }

  const title =
    step === "review"
      ? owned
        ? "Add another copy?"
        : "Add this book?"
      : step === "manual"
        ? "Add a book manually"
        : step === "notfound"
          ? "Book not found"
          : "Add a book"

  const footer =
    step === "review" ? (
      <div className="flex gap-2">
        <Button variant="outline" onClick={back} className="gap-1">
          <ArrowLeft className="size-4" /> Back
        </Button>
        <Button onClick={saveFound} disabled={saving} className="flex-1 sm:ml-auto sm:flex-none">
          {saving ? <Loader2 className="size-4 animate-spin" /> : owned ? <CopyPlus className="size-4" /> : <BookPlus className="size-4" />}
          {owned ? "Add another copy" : "Add to my books"}
        </Button>
      </div>
    ) : step === "manual" ? (
      <div className="flex flex-col gap-2">
        {formError ? <p role="alert" className="text-sm text-destructive">{formError}</p> : null}
        <div className="flex gap-2">
          <Button variant="outline" onClick={back} className="gap-1">
            <ArrowLeft className="size-4" /> Back
          </Button>
          <Button onClick={saveManual} disabled={saving} className="flex-1 sm:ml-auto sm:flex-none">
            {saving ? <Loader2 className="size-4 animate-spin" /> : <BookPlus className="size-4" />}
            Save book
          </Button>
        </div>
      </div>
    ) : undefined

  const copyLabelField = (
    <div className="grid gap-2">
      <Label htmlFor="copy-label">Copy label (optional)</Label>
      <Input
        id="copy-label"
        value={copyLabel}
        onChange={(e) => setCopyLabel(e.target.value)}
        maxLength={60}
        placeholder="e.g. Hardcover, Signed, Gift from Mum"
      />
    </div>
  )

  return (
    <ResponsiveModal
      open={open}
      onOpenChange={(o) => !saving && onOpenChange(o)}
      title={title}
      description={step === "find" ? "Scan the barcode, search by title or type the ISBN." : undefined}
      footer={footer}
      dismissible={!saving && step !== "manual"}
      size={step === "find" || step === "notfound" ? "md" : "lg"}
    >
      {step === "find" && (
        <Tabs value={tab} onValueChange={(v) => setTab(v as typeof tab)} className="gap-5">
          <TabsList className="grid w-full grid-cols-3">
            <TabsTrigger value="scan" className="gap-1.5">
              <ScanLine className="size-4" /> Scan
            </TabsTrigger>
            <TabsTrigger value="search" className="gap-1.5">
              <Search className="size-4" /> Title
            </TabsTrigger>
            <TabsTrigger value="isbn" className="gap-1.5">
              <Keyboard className="size-4" /> ISBN
            </TabsTrigger>
          </TabsList>

          <TabsContent value="scan">
            {tab === "scan" && !looking ? (
              <BarcodeScanner onDetected={(code) => lookup(code)} />
            ) : (
              <div className="flex aspect-[4/3] items-center justify-center gap-2 rounded-xl border text-sm text-muted-foreground">
                <Loader2 className="size-5 animate-spin" /> Looking up {isbn}…
              </div>
            )}
          </TabsContent>

          <TabsContent value="search" className="grid gap-3">
            <form onSubmit={search} className="flex gap-2">
              <Input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Title, author or both"
                maxLength={200}
                className="h-11"
                autoFocus
              />
              <Button type="submit" disabled={searching || query.trim().length < 2} className="h-11">
                {searching ? <Loader2 className="size-4 animate-spin" /> : <Search className="size-4" />}
                <span className="sr-only sm:not-sr-only">Search</span>
              </Button>
            </form>
            {candidates && candidates.length === 0 ? (
              <p className="py-6 text-center text-sm text-muted-foreground">No matches. Try fewer words, or add it manually.</p>
            ) : null}
            {candidates?.length ? (
              <ul className="grid gap-2">
                {candidates.map((c, i) => (
                  <li key={`${c.isbn_13 ?? c.title}-${i}`}>
                    <button
                      type="button"
                      onClick={() => pickCandidate(c, i)}
                      disabled={picking !== null}
                      className="flex w-full items-center gap-3 rounded-lg border p-2 text-left transition hover:bg-muted disabled:opacity-60"
                    >
                      <BookCover url={c.cover_url} title={c.title} className="w-11 shrink-0" />
                      <div className="min-w-0 flex-1">
                        <p className="line-clamp-2 text-sm font-medium">{c.title}</p>
                        <p className="line-clamp-1 text-xs text-muted-foreground">
                          {[c.authors.join(", "), c.published_year].filter(Boolean).join(" · ") || "Unknown author"}
                        </p>
                        <p className="text-[11px] text-muted-foreground/70">
                          {c.isbn_13 ? `ISBN ${c.isbn_13}` : "No ISBN"} · {SOURCE_LABEL[c.source] ?? c.source}
                        </p>
                      </div>
                      {picking === i ? <Loader2 className="size-4 animate-spin" /> : null}
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
          </TabsContent>

          <TabsContent value="isbn">
            <form
              onSubmit={(e) => {
                e.preventDefault()
                lookup(isbn)
              }}
              className="grid gap-3"
            >
              <Label htmlFor="isbn-input">ISBN (10 or 13 digits)</Label>
              <div className="relative">
                <Barcode className="pointer-events-none absolute left-3 top-1/2 size-5 -translate-y-1/2 text-muted-foreground" />
                <Input
                  id="isbn-input"
                  value={isbn}
                  onChange={(e) => {
                    setIsbn(e.target.value)
                    setIsbnError(null)
                  }}
                  inputMode="numeric"
                  autoComplete="off"
                  autoFocus
                  placeholder="978-0-14-118280-3"
                  maxLength={20}
                  aria-invalid={!!isbnError}
                  className="h-12 pl-11 font-mono text-base tracking-wide"
                />
              </div>
              {isbnError ? <p className="text-sm text-destructive">{isbnError}</p> : null}
              <Button type="submit" disabled={looking || !isbn.trim()} className="h-11">
                {looking ? <Loader2 className="size-4 animate-spin" /> : <Search className="size-4" />}
                {looking ? "Searching catalogues…" : "Find book"}
              </Button>
            </form>
          </TabsContent>

          <div className="flex items-center gap-3 pt-2 text-xs text-muted-foreground">
            <div className="h-px flex-1 bg-border" /> or <div className="h-px flex-1 bg-border" />
          </div>
          <Button variant="ghost" onClick={() => startManual()} className="gap-2">
            <PenLine className="size-4" /> Enter details manually
          </Button>
        </Tabs>
      )}

      {step === "notfound" && notFound && (
        <div className="flex flex-col items-center gap-4 py-4 text-center">
          <div className="flex size-14 items-center justify-center rounded-full bg-muted">
            <SearchX className="size-7 text-muted-foreground" />
          </div>
          <div>
            <p className="font-medium">
              No catalogue has ISBN <span className="font-mono">{notFound.isbn}</span>
            </p>
            <p className="mt-1 text-sm text-muted-foreground">
              Checked {notFound.sources.join(", ") || "all sources"}. Small publishers and regional editions are often missing.
            </p>
          </div>
          <div className="grid w-full gap-2 sm:grid-cols-2">
            <Button onClick={() => startManual({ isbn: notFound.isbn })}>
              <PenLine className="size-4" /> Add it manually
            </Button>
            <Button
              variant="outline"
              onClick={() => {
                setStep("find")
                setTab("search")
              }}
            >
              <Search className="size-4" /> Search by title
            </Button>
          </div>
          <Button variant="ghost" size="sm" onClick={back}>
            <ArrowLeft className="size-4" /> Try another ISBN
          </Button>
        </div>
      )}

      {step === "review" && found && (
        <div className="grid gap-6">
          <div className="flex gap-4">
            <BookCover url={found.cover_url} title={found.title} className="w-24 shrink-0 sm:w-32" eager />
            <div className="min-w-0 flex-1">
              <h3 className="font-serif text-xl font-semibold leading-tight sm:text-2xl">{found.title}</h3>
              {found.subtitle ? <p className="mt-0.5 text-sm text-muted-foreground">{found.subtitle}</p> : null}
              <p className="mt-1 text-sm">{found.authors.join(", ") || "Unknown author"}</p>
              <p className="mt-1 text-xs text-muted-foreground">
                {[found.publisher, found.published_year, found.isbn_13 && `ISBN ${found.isbn_13}`].filter(Boolean).join(" · ")}
              </p>
              {found.is_private ? (
                <p className="mt-2 text-[11px] text-muted-foreground/80">Source: your own entry (only you can see it)</p>
              ) : found.sources?.length ? (
                <p className="mt-2 text-[11px] text-muted-foreground/80">
                  Source: {found.sources.map((s) => SOURCE_LABEL[s] ?? s).filter((v, i, a) => a.indexOf(v) === i).join(", ")}
                </p>
              ) : null}
              {owned ? (
                <p className="mt-3 inline-flex items-center gap-1.5 rounded-full bg-success/15 px-2.5 py-1 text-xs font-medium text-[color:var(--success)]">
                  <CheckCircle2 className="size-3.5" />
                  {found.owned_copies && found.owned_copies > 1
                    ? `You have ${found.owned_copies} copies`
                    : "Already in your books"}
                </p>
              ) : null}
            </div>
          </div>
          {found.description ? (
            <p className="line-clamp-5 whitespace-pre-line text-sm leading-relaxed text-muted-foreground">{found.description}</p>
          ) : null}

          {owned ? (
            <div className="grid gap-5 rounded-xl border bg-muted/30 p-4">
              <p className="text-sm text-muted-foreground">
                Got another copy? It will be listed under the same book, with its own label and shelves. Your rating and notes stay shared between copies.
              </p>
              {copyLabelField}
              <ShelfPicker shelves={shelves} value={shelfIds} onChange={setShelfIds} label="Put the new copy on shelves" />
            </div>
          ) : (
            <>
              <ShelfPicker shelves={shelves} value={shelfIds} onChange={setShelfIds} />
              <UserFieldsForm
                value={fields}
                onChange={setFields}
                genreSuggestions={facets.genres}
                tagSuggestions={facets.tags}
                featured={featured}
                autoFilledFrom={autoFrom}
              />
            </>
          )}
        </div>
      )}

      {step === "manual" && (
        <div className="grid gap-8">
          <BookMetaForm value={meta} onChange={setMeta} cover={cover} onCoverChange={setCover} />
          <div className="grid gap-5 border-t pt-6">
            <h4 className="text-sm font-semibold uppercase tracking-wider text-muted-foreground">Your copy</h4>
            {copyLabelField}
            <ShelfPicker shelves={shelves} value={shelfIds} onChange={setShelfIds} />
            <UserFieldsForm
              value={fields}
              onChange={setFields}
              genreSuggestions={facets.genres}
              tagSuggestions={facets.tags}
              featured={featured}
              autoFilledFrom={autoFrom}
            />
          </div>
        </div>
      )}
    </ResponsiveModal>
  )
}
