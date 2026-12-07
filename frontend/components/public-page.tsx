"use client"

import * as React from "react"
import Link from "next/link"
import { usePathname, useRouter, useSearchParams } from "next/navigation"
import { BookOpen, Copy, Library, LogIn, Lock, Search, ShieldX, SquareLibrary, Users } from "lucide-react"
import { BookCover } from "@/components/book-cover"
import { PaginationBar } from "@/components/pagination-bar"
import { ResponsiveModal } from "@/components/responsive-modal"
import { ThemeToggle } from "@/components/theme-toggle"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { useDebounce } from "@/hooks/use-debounce"
import { ApiError, api, errorMessage } from "@/lib/api"
import { clearToken, getToken } from "@/lib/auth"
import type { PublicBook, PublicPage as PublicPageData } from "@/lib/types"
import { cn } from "@/lib/utils"

const PAGE_SIZE = 24
const SORTS = [
  { value: "added_at:desc", label: "Recently added" },
  { value: "title:asc", label: "Title A–Z" },
  { value: "author:asc", label: "Author A–Z" },
  { value: "published_year:desc", label: "Newest editions" },
]

export type PublicKind = "shelf" | "collection"

const WORDS: Record<PublicKind, { label: string; noun: string }> = {
  shelf: { label: "Shared shelf", noun: "shelf" },
  collection: { label: "Shared collection", noun: "collection" },
}

export function PublicPage({ kind, slug }: { kind: PublicKind; slug: string }) {
  return (
    <React.Suspense fallback={null}>
      <PublicPageInner kind={kind} slug={slug} />
    </React.Suspense>
  )
}

function PublicPageInner({ kind, slug }: { kind: PublicKind; slug: string }) {
  const router = useRouter()
  const pathname = usePathname()
  const params = useSearchParams()
  const page = Math.max(1, Number(params.get("page")) || 1)
  const genre = params.get("genre") ?? ""
  const sortValue = SORTS.some((s) => s.value === params.get("sort")) ? params.get("sort")! : SORTS[0].value
  const [sort, order] = sortValue.split(":") as [string, "asc" | "desc"]
  const words = WORDS[kind]

  const [search, setSearch] = React.useState(params.get("q") ?? "")
  const q = useDebounce(search.trim(), 350)

  const [data, setData] = React.useState<PublicPageData | null>(null)
  const [loading, setLoading] = React.useState(true)
  const [error, setError] = React.useState<{ status: number; message: string } | null>(null)
  const [selected, setSelected] = React.useState<PublicBook | null>(null)

  const setParams = React.useCallback(
    (patch: Record<string, string | number | null>, resetPage = true) => {
      const next = new URLSearchParams(params.toString())
      for (const [k, v] of Object.entries(patch)) {
        if (v === null || v === "") next.delete(k)
        else next.set(k, String(v))
      }
      if (resetPage && !("page" in patch)) next.delete("page")
      const qs = next.toString()
      router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false })
    },
    [params, pathname, router],
  )

  React.useEffect(() => {
    if ((params.get("q") ?? "") !== q) setParams({ q })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q])

  React.useEffect(() => {
    const ctrl = new AbortController()
    setLoading(true)
    const query = { q: params.get("q") ?? "", genre, page, page_size: PAGE_SIZE, sort, order }
    const req =
      kind === "shelf" ? api.publicShelf(slug, query, ctrl.signal) : api.publicCollection(slug, query, ctrl.signal)
    req
      .then((d) => {
        setData(d)
        setError(null)
      })
      .catch((e) => {
        if ((e as Error)?.name === "AbortError") return
        setError({ status: e instanceof ApiError ? e.status : 0, message: errorMessage(e) })
      })
      .finally(() => !ctrl.signal.aborted && setLoading(false))
    return () => ctrl.abort()
  }, [kind, slug, params, genre, page, sort, order])

  // Invite-only page: sign in, or this account isn't on the list.
  if (error?.status === 401 || error?.status === 403) {
    return (
      <Shell>
        <AccessGate noun={words.noun} needsLogin={error.status === 401} returnTo={pathname} />
      </Shell>
    )
  }

  if (error?.status === 404) {
    return (
      <Shell>
        <div className="flex min-h-[60vh] flex-col items-center justify-center px-4 text-center">
          <div className="mb-5 flex size-16 items-center justify-center rounded-full bg-secondary">
            <Lock className="size-7 text-muted-foreground" />
          </div>
          <h1 className="font-serif text-2xl font-semibold">This {words.noun} isn&apos;t available</h1>
          <p className="mt-2 max-w-sm text-sm text-muted-foreground">
            The link may be wrong, or the owner has made the {words.noun} private or created a new link.
          </p>
          <Button asChild className="mt-6 rounded-full">
            <Link href="/">Create your own library</Link>
          </Button>
        </div>
      </Shell>
    )
  }

  const info = data?.shelf ?? data?.collection

  return (
    <Shell>
      <section className="border-b bg-secondary/40">
        <div className="mx-auto max-w-7xl px-4 py-8 sm:px-6 sm:py-12">
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-xs font-semibold uppercase tracking-widest text-muted-foreground">{words.label}</p>
            {info?.visibility === "restricted" ? (
              <span className="inline-flex items-center gap-1 rounded-full border bg-background px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
                <Users className="size-3" /> {info.viewer === "owner" ? "Invite only (you own this)" : "Shared with you"}
              </span>
            ) : null}
          </div>
          {info ? (
            <>
              <h1 className="mt-2 break-words font-serif text-3xl font-semibold sm:text-5xl">{info.name}</h1>
              <p className="mt-2 text-muted-foreground">
                {info.book_count} book{info.book_count === 1 ? "" : "s"}
              </p>
              {info.shelves?.length ? (
                <div className="mt-5 flex flex-wrap gap-2">
                  {info.shelves.map((s) => (
                    <Link
                      key={s.slug}
                      href={`/shelf/${s.slug}`}
                      className="inline-flex items-center gap-1.5 rounded-full border bg-background px-3 py-1.5 text-sm transition hover:bg-muted"
                    >
                      <SquareLibrary className="size-3.5 text-muted-foreground" />
                      {s.name}
                      <span className="text-xs text-muted-foreground">{s.book_count}</span>
                    </Link>
                  ))}
                </div>
              ) : null}
            </>
          ) : (
            <div className="mt-3 space-y-3">
              <div className="h-10 w-64 max-w-full animate-pulse rounded bg-muted" />
              <div className="h-4 w-24 animate-pulse rounded bg-muted" />
            </div>
          )}
        </div>
      </section>

      <div className="mx-auto max-w-7xl px-4 py-6 sm:px-6">
        <div className="mb-6 flex flex-col gap-3 sm:flex-row sm:items-center">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search by title or author"
              maxLength={200}
              className="h-10 rounded-full pl-9"
              aria-label={`Search this ${words.noun}`}
            />
          </div>
          <div className="flex flex-wrap gap-2 sm:flex-nowrap">
            <Select value={genre || "all"} onValueChange={(v) => setParams({ genre: v === "all" ? null : v })}>
              <SelectTrigger className="h-10 flex-1 rounded-full sm:w-44 sm:flex-none" aria-label="Genre">
                <SelectValue placeholder="All genres" />
              </SelectTrigger>
              <SelectContent className="z-[100] max-h-80">
                <SelectItem value="all">All genres</SelectItem>
                {info?.genres?.map((g) => (
                  <SelectItem key={g} value={g}>
                    {g}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select value={sortValue} onValueChange={(v) => setParams({ sort: v })}>
              <SelectTrigger className="h-10 flex-1 rounded-full sm:w-44 sm:flex-none" aria-label="Sort">
                <SelectValue />
              </SelectTrigger>
              <SelectContent className="z-[100] max-h-80">
                {SORTS.map((s) => (
                  <SelectItem key={s.value} value={s.value}>
                    {s.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>

        {error ? (
          <div className="flex min-h-[40vh] flex-col items-center justify-center gap-3 text-center">
            <p className="text-muted-foreground">{error.message}</p>
            <Button variant="outline" onClick={() => window.location.reload()}>
              Try again
            </Button>
          </div>
        ) : !data && loading ? (
          <Grid>
            {Array.from({ length: 12 }).map((_, i) => (
              <div key={i}>
                <div className="aspect-[2/3] w-full animate-pulse rounded-md bg-muted" />
                <div className="mt-2 h-3 w-4/5 animate-pulse rounded bg-muted" />
              </div>
            ))}
          </Grid>
        ) : data && data.items.length ? (
          <>
            <Grid className={cn(loading && "opacity-60 transition-opacity")}>
              {data.items.map((b, i) => (
                <button
                  key={`${b.isbn_13 ?? b.title}-${i}`}
                  type="button"
                  onClick={() => setSelected(b)}
                  className="group text-left focus-visible:outline-none"
                >
                  <div className="relative">
                    <BookCover
                      url={b.cover_url}
                      title={b.title}
                      className="w-full transition group-hover:-translate-y-1 group-hover:shadow-lg group-focus-visible:ring-2 group-focus-visible:ring-ring"
                    />
                    {b.copies && b.copies > 1 ? (
                      <span className="absolute right-1.5 top-1.5 rounded-full bg-background/90 px-1.5 py-0.5 text-[10px] font-semibold shadow">
                        ×{b.copies}
                      </span>
                    ) : null}
                  </div>
                  <p className="mt-2 line-clamp-2 text-sm font-medium leading-snug">{b.title}</p>
                  <p className="line-clamp-1 text-xs text-muted-foreground">{b.authors.join(", ") || "Unknown author"}</p>
                </button>
              ))}
            </Grid>
            <PaginationBar
              className="mt-10"
              page={data.page}
              totalPages={data.total_pages}
              total={data.total}
              pageSize={data.page_size}
              onPageChange={(p) => {
                setParams({ page: p }, false)
                window.scrollTo({ top: 0, behavior: "smooth" })
              }}
            />
          </>
        ) : (
          <div className="flex min-h-[40vh] flex-col items-center justify-center text-center">
            <BookOpen className="mb-3 size-10 text-muted-foreground/50" />
            <p className="text-muted-foreground">
              {params.get("q") || genre ? "No books match your search." : `This ${words.noun} has no books yet.`}
            </p>
          </div>
        )}
      </div>

      {selected ? (
        <ResponsiveModal open onOpenChange={(o) => !o && setSelected(null)} title={selected.title} description={selected.authors.join(", ")} size="lg">
          <div className="grid gap-5 sm:grid-cols-[10rem_1fr] sm:gap-6">
            <BookCover url={selected.cover_url} title={selected.title} className="mx-auto w-36 sm:mx-0 sm:w-40" eager />
            <div className="min-w-0 space-y-4">
              {selected.subtitle ? <p className="text-muted-foreground">{selected.subtitle}</p> : null}
              <dl className="grid grid-cols-2 gap-3 text-sm">
                {selected.publisher ? (
                  <div>
                    <dt className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Publisher</dt>
                    <dd>{selected.publisher}</dd>
                  </div>
                ) : null}
                {selected.published_year ? (
                  <div>
                    <dt className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Published</dt>
                    <dd>{selected.published_year}</dd>
                  </div>
                ) : null}
                {selected.isbn_13 ? (
                  <div>
                    <dt className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">ISBN</dt>
                    <dd className="font-mono text-xs">{selected.isbn_13}</dd>
                  </div>
                ) : null}
                {selected.copies && selected.copies > 1 ? (
                  <div>
                    <dt className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Copies</dt>
                    <dd className="inline-flex items-center gap-1">
                      <Copy className="size-3.5 text-muted-foreground" /> {selected.copies}
                    </dd>
                  </div>
                ) : null}
              </dl>
              {selected.genres.length ? (
                <div className="flex flex-wrap gap-1.5">
                  {selected.genres.map((g) => (
                    <span key={g} className="rounded-full bg-secondary px-2.5 py-0.5 text-xs text-secondary-foreground">
                      {g}
                    </span>
                  ))}
                </div>
              ) : null}
              {selected.description ? (
                <p className="whitespace-pre-line text-sm leading-relaxed">{selected.description}</p>
              ) : (
                <p className="text-sm italic text-muted-foreground">No description available.</p>
              )}
            </div>
          </div>
        </ResponsiveModal>
      ) : null}
    </Shell>
  )
}

function Grid({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <div
      className={cn(
        "grid grid-cols-2 gap-x-4 gap-y-6 min-[480px]:grid-cols-3 sm:gap-x-5 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6",
        className,
      )}
    >
      {children}
    </div>
  )
}

/** Shown instead of the page when it is invite-only and the visitor can't open it. */
function AccessGate({ noun, needsLogin, returnTo }: { noun: string; needsLogin: boolean; returnTo: string }) {
  const [email, setEmail] = React.useState<string | null>(null)
  React.useEffect(() => {
    if (!needsLogin) api.me().then((u) => setEmail(u.email)).catch(() => {})
  }, [needsLogin])
  const signInHref = `/?next=${encodeURIComponent(returnTo)}`

  return (
    <div className="flex min-h-[60vh] flex-col items-center justify-center px-4 text-center">
      <div className="mb-5 flex size-16 items-center justify-center rounded-full bg-secondary">
        {needsLogin ? <Users className="size-7 text-muted-foreground" /> : <ShieldX className="size-7 text-muted-foreground" />}
      </div>
      <h1 className="font-serif text-2xl font-semibold">
        {needsLogin ? `This ${noun} is shared with specific people` : "You don't have access"}
      </h1>
      <p className="mt-2 max-w-sm text-sm text-muted-foreground">
        {needsLogin
          ? "Sign in with the account the owner invited to see it."
          : `${email ? `You're signed in as ${email}. ` : ""}This account isn't on the owner's list. Ask them to add your email, or switch to the account they invited.`}
      </p>
      <div className="mt-6 flex flex-wrap justify-center gap-2">
        {needsLogin ? (
          <Button
            className="rounded-full"
            onClick={() => {
              // A token the server no longer accepts (e.g. after a password
              // reset) would otherwise bounce straight back here.
              clearToken()
              window.location.href = signInHref
            }}
          >
            <LogIn className="size-4" /> Sign in
          </Button>
        ) : (
          <Button
            className="rounded-full"
            variant="outline"
            onClick={() => {
              clearToken()
              window.location.href = signInHref
            }}
          >
            <LogIn className="size-4" /> Switch account
          </Button>
        )}
        <Button asChild variant="ghost" className="rounded-full">
          <Link href={needsLogin ? "/" : "/dashboard"}>{needsLogin ? "Create an account" : "Go to my books"}</Link>
        </Button>
      </div>
    </div>
  )
}

function Shell({ children }: { children: React.ReactNode }) {
  const [signedIn, setSignedIn] = React.useState(false)
  React.useEffect(() => setSignedIn(!!getToken()), [])
  return (
    <div className="min-h-[100dvh] bg-background">
      <header className="sticky top-0 z-20 border-b bg-background/85 backdrop-blur-md">
        <div className="mx-auto flex h-14 max-w-7xl items-center justify-between px-4 sm:px-6">
          <Link href="/" className="flex items-center gap-2 text-primary">
            <Library className="size-5" />
            <span className="font-serif text-lg font-bold">Athenaeum</span>
          </Link>
          <div className="flex items-center gap-1">
            <ThemeToggle />
            <Button asChild variant="outline" size="sm" className="rounded-full">
              <Link href={signedIn ? "/dashboard" : "/"}>{signedIn ? "My books" : "Sign in"}</Link>
            </Button>
          </div>
        </div>
      </header>
      {children}
    </div>
  )
}
