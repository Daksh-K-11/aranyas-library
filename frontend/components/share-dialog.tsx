"use client"

import * as React from "react"
import { Copy, ExternalLink, Globe, Loader2, Lock, RefreshCw, Share2 } from "lucide-react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import { api, errorMessage, publicCollectionUrl, publicShelfUrl } from "@/lib/api"
import type { CollectionLink, Shelf } from "@/lib/types"

const PRIVACY_NOTE =
  "Visitors see covers, titles, authors, descriptions and genres. Your ratings, notes, tags and reading status stay private."

/** Presentation shared by shelf and collection sharing. */
function ShareDialogView({
  open,
  title,
  description,
  isPublic,
  url,
  busy,
  privateText,
  onToggle,
  onRegenerate,
  onClose,
}: {
  open: boolean
  title: string
  description: string
  isPublic: boolean
  url: string
  busy: "toggle" | "regen" | null
  privateText: string
  onToggle: (v: boolean) => void
  onRegenerate: () => void
  onClose: () => void
}) {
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

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>

        <label className="flex items-center justify-between gap-4 rounded-lg border p-3">
          <span className="flex items-center gap-3">
            {isPublic ? <Globe className="size-5 text-[color:var(--success)]" /> : <Lock className="size-5 text-muted-foreground" />}
            <span>
              <span className="block text-sm font-medium">{isPublic ? "Public" : "Private"}</span>
              <span className="block text-xs text-muted-foreground">
                {isPublic ? "Anyone with the link can view" : privateText}
              </span>
            </span>
          </span>
          <Switch checked={isPublic} disabled={busy !== null} onCheckedChange={onToggle} />
        </label>

        {isPublic && url ? (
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
              Creating a new link stops the old one from working, in case it was shared too widely.
            </p>
          </div>
        ) : (
          <p className="rounded-lg bg-muted px-3 py-2 text-sm text-muted-foreground">
            Turn on the public link to get a URL you can share.
          </p>
        )}

        <DialogFooter>
          <Button onClick={onClose}>Done</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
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
  const [busy, setBusy] = React.useState<"toggle" | "regen" | null>(null)

  const run = async (kind: "toggle" | "regen", fn: () => Promise<{ shelf: Shelf }>, ok: string) => {
    setBusy(kind)
    try {
      const { shelf: updated } = await fn()
      onChanged(updated)
      toast.success(ok)
    } catch (err) {
      toast.error(errorMessage(err))
    } finally {
      setBusy(null)
    }
  }

  return (
    <ShareDialogView
      open={!!shelf}
      title={`Share “${shelf?.name ?? ""}”`}
      description={PRIVACY_NOTE}
      isPublic={!!shelf?.is_public}
      url={shelf ? publicShelfUrl(shelf.slug) : ""}
      busy={busy}
      privateText="Only you can see this shelf"
      onToggle={(v) =>
        shelf && run("toggle", () => api.updateShelf(shelf.id, { is_public: v }), v ? "Shelf is now public" : "Shelf is now private")
      }
      onRegenerate={() =>
        shelf && run("regen", () => api.regenerateShelfLink(shelf.id), "New link created. The old link no longer works.")
      }
      onClose={onClose}
    />
  )
}

/** Public link for "All my books". */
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
  const [busy, setBusy] = React.useState<"toggle" | "regen" | null>(null)

  React.useEffect(() => {
    if (!open) return
    api
      .collection()
      .then(setInfo)
      .catch((e) => toast.error(errorMessage(e)))
  }, [open])

  const run = async (kind: "toggle" | "regen", fn: () => Promise<CollectionLink>, ok: string) => {
    setBusy(kind)
    try {
      const next = await fn()
      setInfo(next)
      onChanged?.(next)
      toast.success(ok)
    } catch (err) {
      toast.error(errorMessage(err))
    } finally {
      setBusy(null)
    }
  }

  return (
    <ShareDialogView
      open={open}
      title="Share all my books"
      description={`${PRIVACY_NOTE} Your public shelves are listed on the page too.`}
      isPublic={!!info?.is_public}
      url={info?.slug ? publicCollectionUrl(info.slug) : ""}
      busy={info ? busy : "toggle"}
      privateText="Only you can see your collection"
      onToggle={(v) =>
        run("toggle", () => api.updateCollection(v), v ? "Your collection is now public" : "Your collection is now private")
      }
      onRegenerate={() => run("regen", () => api.regenerateCollectionLink(), "New link created. The old link no longer works.")}
      onClose={onClose}
    />
  )
}
