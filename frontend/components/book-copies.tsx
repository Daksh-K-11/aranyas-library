"use client"

import * as React from "react"
import { Check, CopyPlus, Globe, Loader2, Minus, Pencil, Plus, SquareLibrary, Trash2, X } from "lucide-react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { api, errorMessage } from "@/lib/api"
import { copyName, type BookCopy, type Shelf, type UserBook } from "@/lib/types"
import { cn } from "@/lib/utils"

/**
 * Copies of one book and the shelves each copy sits on.
 * With a single copy it reads as plain "shelves" so the common case stays simple.
 */
export function BookCopies({
  book,
  shelves,
  onChanged,
}: {
  book: UserBook
  shelves: Shelf[]
  onChanged: (updated: UserBook) => void
}) {
  const [busy, setBusy] = React.useState<string | null>(null)
  const [adding, setAdding] = React.useState(false)
  const [newLabel, setNewLabel] = React.useState("")
  const copies = book.copies ?? []
  const many = copies.length > 1

  const run = async (key: string, fn: () => Promise<UserBook>, ok?: string) => {
    setBusy(key)
    try {
      const updated = await fn()
      onChanged(updated)
      if (ok) toast.success(ok)
      return updated
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setBusy(null)
    }
  }

  const toggleShelf = (copy: BookCopy, shelfId: string) => {
    const current = copy.shelf_ids ?? []
    const next = current.includes(shelfId) ? current.filter((s) => s !== shelfId) : [...current, shelfId]
    return run(`${copy.id}:${shelfId}`, () => api.setCopyShelves(book.user_book_id, copy.id, next))
  }

  const addCopy = async () => {
    const res = await run(
      "add",
      () => api.addCopy(book.user_book_id, { label: newLabel.trim() || null }),
      "Added another copy",
    )
    if (res) {
      setAdding(false)
      setNewLabel("")
    }
  }

  return (
    <section className="grid gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          {many ? `Your copies (${copies.length})` : "Shelves"}
        </h4>
        {!adding ? (
          <Button variant="ghost" size="sm" className="h-8 gap-1.5 text-xs" onClick={() => setAdding(true)}>
            <CopyPlus className="size-3.5" /> Add another copy
          </Button>
        ) : null}
      </div>

      {adding ? (
        <div className="flex flex-col gap-2 rounded-xl border border-dashed p-3 sm:flex-row sm:items-center">
          <Input
            value={newLabel}
            onChange={(e) => setNewLabel(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && addCopy()}
            placeholder="Label for the new copy (optional), e.g. Paperback"
            maxLength={60}
            autoFocus
            className="h-9"
          />
          <div className="flex gap-2">
            <Button size="sm" onClick={addCopy} disabled={busy === "add"} className="flex-1 sm:flex-none">
              {busy === "add" ? <Loader2 className="size-4 animate-spin" /> : <Plus className="size-4" />} Add copy
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setAdding(false)} aria-label="Cancel">
              <X className="size-4" />
            </Button>
          </div>
        </div>
      ) : null}

      {copies.length === 0 ? (
        <div className="h-8 w-48 animate-pulse rounded-full bg-muted" />
      ) : (
        <div className="grid gap-3">
          {copies.map((copy) => (
            <CopyRow
              key={copy.id}
              copy={copy}
              shelves={shelves}
              showHeader={many}
              busy={busy}
              onToggle={(shelfId) => toggleShelf(copy, shelfId)}
              onRename={(label) =>
                run(`label:${copy.id}`, () => api.editCopy(book.user_book_id, copy.id, { label: label || null }))
              }
              onDelete={
                many
                  ? () => run(`del:${copy.id}`, () => api.deleteCopy(book.user_book_id, copy.id), `Removed ${copyName(copy)}`)
                  : undefined
              }
            />
          ))}
        </div>
      )}
      {!shelves.length ? (
        <p className="text-xs text-muted-foreground">Create a shelf in the sidebar to start organising your books.</p>
      ) : null}
    </section>
  )
}

function CopyRow({
  copy,
  shelves,
  showHeader,
  busy,
  onToggle,
  onRename,
  onDelete,
}: {
  copy: BookCopy
  shelves: Shelf[]
  showHeader: boolean
  busy: string | null
  onToggle: (shelfId: string) => void
  onRename: (label: string) => Promise<unknown>
  onDelete?: () => void
}) {
  const [editing, setEditing] = React.useState(false)
  const [label, setLabel] = React.useState(copy.label ?? "")
  const [confirming, setConfirming] = React.useState(false)
  React.useEffect(() => setLabel(copy.label ?? ""), [copy.label])

  const on = new Set(copy.shelf_ids ?? [])
  const saveLabel = async () => {
    await onRename(label.trim())
    setEditing(false)
  }

  const pills = shelves.length ? (
    <div className="flex flex-wrap gap-2">
      {shelves.map((s) => {
        const active = on.has(s.id)
        const working = busy === `${copy.id}:${s.id}`
        return (
          <button
            key={s.id}
            type="button"
            onClick={() => onToggle(s.id)}
            disabled={working}
            aria-pressed={active}
            title={active ? `Take ${copyName(copy)} off “${s.name}”` : `Put ${copyName(copy)} on “${s.name}”`}
            className={cn(
              "inline-flex max-w-full items-center gap-1 rounded-full px-3 py-1 text-xs transition",
              active
                ? "bg-primary text-primary-foreground hover:bg-primary/90"
                : "border border-dashed text-muted-foreground hover:border-solid hover:bg-muted hover:text-foreground",
            )}
          >
            {working ? (
              <Loader2 className="size-3 animate-spin" />
            ) : active ? (
              s.is_public ? <Globe className="size-3" /> : <SquareLibrary className="size-3" />
            ) : (
              <Plus className="size-3" />
            )}
            <span className="truncate">{s.name}</span>
            {active && !working ? <Minus className="size-3 opacity-70" aria-hidden /> : null}
          </button>
        )
      })}
    </div>
  ) : null

  if (!showHeader) return pills

  return (
    <div className="grid gap-2.5 rounded-xl border p-3">
      <div className="flex items-center gap-2">
        {editing ? (
          <>
            <Input
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") saveLabel()
                if (e.key === "Escape") setEditing(false)
              }}
              maxLength={60}
              autoFocus
              placeholder={`Copy ${copy.number}`}
              className="h-8"
            />
            <Button size="icon" variant="ghost" className="size-8" onClick={saveLabel} aria-label="Save label">
              {busy === `label:${copy.id}` ? <Loader2 className="size-4 animate-spin" /> : <Check className="size-4" />}
            </Button>
          </>
        ) : (
          <>
            <span className="min-w-0 truncate text-sm font-medium">{copyName(copy)}</span>
            {copy.condition ? <span className="text-xs text-muted-foreground">· {copy.condition}</span> : null}
            <Button
              size="icon"
              variant="ghost"
              className="size-7 text-muted-foreground"
              onClick={() => setEditing(true)}
              aria-label={`Rename ${copyName(copy)}`}
            >
              <Pencil className="size-3.5" />
            </Button>
          </>
        )}
        {onDelete && !editing ? (
          confirming ? (
            <span className="ml-auto flex items-center gap-1">
              <Button size="sm" variant="destructive" className="h-7 px-2 text-xs" onClick={onDelete} disabled={busy === `del:${copy.id}`}>
                {busy === `del:${copy.id}` ? <Loader2 className="size-3 animate-spin" /> : null} Remove copy
              </Button>
              <Button size="icon" variant="ghost" className="size-7" onClick={() => setConfirming(false)} aria-label="Keep copy">
                <X className="size-3.5" />
              </Button>
            </span>
          ) : (
            <Button
              size="icon"
              variant="ghost"
              className="ml-auto size-7 text-muted-foreground hover:text-destructive"
              onClick={() => setConfirming(true)}
              aria-label={`Remove ${copyName(copy)}`}
            >
              <Trash2 className="size-3.5" />
            </Button>
          )
        ) : null}
      </div>
      {pills ?? <p className="text-xs text-muted-foreground">Not on any shelf.</p>}
    </div>
  )
}
