"use client"

import * as React from "react"
import { Copy, ExternalLink, Globe, Loader2, Lock, RefreshCw, Share2, UserPlus, Users, X } from "lucide-react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { api, errorMessage, publicCollectionUrl, publicShelfUrl } from "@/lib/api"
import type { AccessEntry, CollectionLink, Shelf, Visibility } from "@/lib/types"
import { cn } from "@/lib/utils"

const PRIVACY_NOTE =
  "Visitors see covers, titles, authors, descriptions and genres. Your ratings, notes, tags and reading status always stay private."

export const VISIBILITY_META: Record<Visibility, { label: string; short: string; icon: typeof Globe }> = {
  private: { label: "Private", short: "Only you", icon: Lock },
  restricted: { label: "Only people I choose", short: "Invited accounts", icon: Users },
  public: { label: "Anyone with the link", short: "Public", icon: Globe },
}

/** Icon for a shelf / collection in lists, coloured by visibility. */
export function VisibilityIcon({ visibility, className }: { visibility: Visibility; className?: string }) {
  if (visibility === "public") return <Globe className={cn("text-[color:var(--success)]", className)} aria-label="Public" />
  if (visibility === "restricted") return <Users className={cn("text-[color:var(--info)]", className)} aria-label="Shared with invited accounts" />
  return null
}

type Busy = "visibility" | "regen" | "invite" | `remove:${string}` | null

/** Presentation shared by shelf and collection sharing. */
function ShareDialogView({
  open,
  title,
  noun,
  visibility,
  access,
  url,
  busy,
  onVisibility,
  onRegenerate,
  onInvite,
  onRemove,
  onClose,
}: {
  open: boolean
  title: string
  noun: string
  visibility: Visibility
  access: AccessEntry[]
  url: string
  busy: Busy
  onVisibility: (v: Visibility) => void
  onRegenerate: () => void
  onInvite: (email: string) => Promise<boolean>
  onRemove: (entry: AccessEntry) => void
  onClose: () => void
}) {
  const [email, setEmail] = React.useState("")
  React.useEffect(() => {
    if (!open) setEmail("")
  }, [open])

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url)
      toast.success("Link copied")
    } catch {
      toast.error("Could not copy. Select the link and copy it manually.")
    }
  }

  const share = async () => {
    if (navigator.share) {
      try {
        await navigator.share({ title, url })
      } catch {}
    } else copy()
  }

  const invite = async (e: React.FormEvent) => {
    e.preventDefault()
    const value = email.trim()
    if (!value) return
    if (await onInvite(value)) setEmail("")
  }

  const describe: Record<Visibility, string> = {
    private: `Only you can see this ${noun}.`,
    restricted: `Only the accounts you add below can open the link, after signing in. Anyone else sees "no access".`,
    public: "Anyone who has the link can view it, no account needed.",
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{PRIVACY_NOTE}</DialogDescription>
        </DialogHeader>

        {/* who can open the link */}
        <div role="radiogroup" aria-label="Who can open the link" className="grid gap-2">
          {(Object.keys(VISIBILITY_META) as Visibility[]).map((v) => {
            const meta = VISIBILITY_META[v]
            const Icon = meta.icon
            const active = visibility === v
            return (
              <button
                key={v}
                type="button"
                role="radio"
                aria-checked={active}
                disabled={busy !== null}
                onClick={() => !active && onVisibility(v)}
                className={cn(
                  "flex items-start gap-3 rounded-lg border p-3 text-left transition disabled:cursor-wait",
                  active ? "border-primary bg-primary/5 ring-1 ring-primary" : "hover:bg-muted",
                )}
              >
                <Icon className={cn("mt-0.5 size-5 shrink-0", active ? "text-primary" : "text-muted-foreground")} />
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-medium">{meta.label}</span>
                  <span className="block text-xs text-muted-foreground">{describe[v]}</span>
                </span>
                {busy === "visibility" && active ? <Loader2 className="size-4 animate-spin" /> : null}
                <span
                  className={cn(
                    "mt-0.5 size-4 shrink-0 rounded-full border-2",
                    active ? "border-primary bg-primary shadow-[inset_0_0_0_2px_var(--background)]" : "border-muted-foreground/40",
                  )}
                  aria-hidden
                />
              </button>
            )
          })}
        </div>

        {/* invited accounts */}
        {visibility === "restricted" ? (
          <div className="grid gap-3 rounded-lg border p-3">
            <div>
              <p className="text-sm font-medium">People with access</p>
              <p className="text-xs text-muted-foreground">
                Add the email of an existing account. People who don&apos;t have an account yet need to sign up first.
              </p>
            </div>
            <form onSubmit={invite} className="flex gap-2">
              <Input
                type="email"
                inputMode="email"
                autoComplete="off"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="friend@example.com"
                maxLength={254}
                className="h-9"
                aria-label="Email to invite"
              />
              <Button type="submit" size="sm" className="h-9" disabled={!email.trim() || busy !== null}>
                {busy === "invite" ? <Loader2 className="size-4 animate-spin" /> : <UserPlus className="size-4" />}
                <span className="hidden sm:inline">Add</span>
              </Button>
            </form>
            {access.length ? (
              <ul className="grid gap-1">
                {access.map((a) => (
                  <li key={a.user_id} className="flex items-center gap-2 rounded-md bg-muted/50 py-1 pl-3 pr-1 text-sm">
                    <span className="min-w-0 flex-1 truncate">{a.email}</span>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="size-7 shrink-0 text-muted-foreground hover:text-destructive"
                      onClick={() => onRemove(a)}
                      disabled={busy !== null}
                      aria-label={`Remove access for ${a.email}`}
                      title="Remove access"
                    >
                      {busy === `remove:${a.user_id}` ? <Loader2 className="size-3.5 animate-spin" /> : <X className="size-3.5" />}
                    </Button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-xs text-muted-foreground">Nobody yet. Until you add someone, only you can open it.</p>
            )}
          </div>
        ) : null}

        {/* the link */}
        {visibility !== "private" && url ? (
          <div className="grid gap-3">
            <div className="flex gap-2">
              <Input readOnly value={url} onFocus={(e) => e.currentTarget.select()} className="font-mono text-xs" />
              <Button variant="secondary" size="icon" onClick={copy} aria-label="Copy link">
                <Copy className="size-4" />
              </Button>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" size="sm" onClick={share}>
                <Share2 className="size-4" /> Share
              </Button>
              <Button variant="outline" size="sm" asChild>
                <a href={url} target="_blank" rel="noopener noreferrer">
                  <ExternalLink className="size-4" /> Open
                </a>
              </Button>
              <Button variant="ghost" size="sm" onClick={onRegenerate} disabled={busy !== null} className="sm:ml-auto">
                {busy === "regen" ? <Loader2 className="size-4 animate-spin" /> : <RefreshCw className="size-4" />}
                New link
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">
              {visibility === "restricted"
                ? "Send this link to the people you added. They'll be asked to sign in."
                : "Creating a new link stops the old one from working, in case it was shared too widely."}
            </p>
          </div>
        ) : visibility === "private" ? (
          <p className="rounded-lg bg-muted px-3 py-2 text-sm text-muted-foreground">
            Choose who can open it to get a link you can share.
          </p>
        ) : null}

        <DialogFooter>
          <Button onClick={onClose}>Done</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function useBusy() {
  const [busy, setBusy] = React.useState<Busy>(null)
  const run = async <T,>(kind: Exclude<Busy, null>, fn: () => Promise<T>, ok?: string): Promise<T | null> => {
    setBusy(kind)
    try {
      const out = await fn()
      if (ok) toast.success(ok)
      return out
    } catch (err) {
      toast.error(errorMessage(err))
      return null
    } finally {
      setBusy(null)
    }
  }
  return { busy, run }
}

const VISIBILITY_TOAST: Record<Visibility, string> = {
  private: "Now private: only you can see it",
  restricted: "Now shared with the accounts you choose",
  public: "Now public: anyone with the link can view it",
}

export function ShareShelfDialog({
  shelf,
  onClose,
  onChanged,
}: {
  shelf: Shelf | null
  onClose: () => void
  onChanged: (shelf: Shelf) => void
}) {
  const { busy, run } = useBusy()
  const apply = (res: { shelf: Shelf } | null) => {
    if (res) onChanged(res.shelf)
    return !!res
  }

  return (
    <ShareDialogView
      open={!!shelf}
      title={`Share “${shelf?.name ?? ""}”`}
      noun="shelf"
      visibility={shelf?.visibility ?? "private"}
      access={shelf?.access ?? []}
      url={shelf ? publicShelfUrl(shelf.slug) : ""}
      busy={busy}
      onVisibility={async (v) => {
        if (shelf) apply(await run("visibility", () => api.updateShelf(shelf.id, { visibility: v }), VISIBILITY_TOAST[v]))
      }}
      onRegenerate={async () => {
        if (shelf)
          apply(await run("regen", () => api.regenerateShelfLink(shelf.id), "New link created. The old link no longer works."))
      }}
      onInvite={async (email) =>
        shelf ? apply(await run("invite", () => api.addShelfAccess(shelf.id, email), `${email} can now open this shelf`)) : false
      }
      onRemove={async (a) => {
        if (shelf) apply(await run(`remove:${a.user_id}`, () => api.removeShelfAccess(shelf.id, a.user_id), `Removed ${a.email}`))
      }}
      onClose={onClose}
    />
  )
}

/** Sharing for "All my books". */
export function ShareCollectionDialog({
  open,
  onClose,
  onChanged,
}: {
  open: boolean
  onClose: () => void
  onChanged?: (c: CollectionLink) => void
}) {
  const [info, setInfo] = React.useState<CollectionLink | null>(null)
  const { busy, run } = useBusy()

  React.useEffect(() => {
    if (!open) return
    api
      .collection()
      .then(setInfo)
      .catch((e) => toast.error(errorMessage(e)))
  }, [open])

  const apply = (next: CollectionLink | null) => {
    if (next) {
      setInfo(next)
      onChanged?.(next)
    }
    return !!next
  }

  return (
    <ShareDialogView
      open={open}
      title="Share all my books"
      noun="collection"
      visibility={info?.visibility ?? "private"}
      access={info?.access ?? []}
      url={info?.slug ? publicCollectionUrl(info.slug) : ""}
      busy={info ? busy : "visibility"}
      onVisibility={async (v) => {
        apply(await run("visibility", () => api.updateCollection(v), VISIBILITY_TOAST[v]))
      }}
      onRegenerate={async () => {
        apply(await run("regen", () => api.regenerateCollectionLink(), "New link created. The old link no longer works."))
      }}
      onInvite={async (email) =>
        apply(await run("invite", () => api.addCollectionAccess(email), `${email} can now open your collection`))
      }
      onRemove={async (a) => {
        apply(await run(`remove:${a.user_id}`, () => api.removeCollectionAccess(a.user_id), `Removed ${a.email}`))
      }}
      onClose={onClose}
    />
  )
}
