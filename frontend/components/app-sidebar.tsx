"use client"

import * as React from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import {
  BookOpen,
  Edit3,
  LibraryIcon,
  Loader2,
  LogOut,
  MoreHorizontal,
  Plus,
  Share2,
  SquareLibrary,
  Trash2,
  Users,
} from "lucide-react"
import { toast } from "sonner"
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupAction,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuAction,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSkeleton,
  useSidebar,
} from "@/components/ui/sidebar"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { ThemeToggle } from "@/components/theme-toggle"
import { ShareCollectionDialog, ShareShelfDialog, VISIBILITY_META, VisibilityIcon } from "@/components/share-dialog"
import { api, errorMessage } from "@/lib/api"
import { clearToken } from "@/lib/auth"
import type { SharedWithMe, Shelf, Visibility } from "@/lib/types"
import { cn } from "@/lib/utils"

interface AppSidebarProps {
  shelves: Shelf[]
  loading: boolean
  activeShelfId: string | null
  onShelfSelect: (id: string | null) => void
  onShelvesChange: () => void
  totalBooks: number | null
  collectionVisibility: Visibility
  onCollectionChange: () => void
  user?: { email: string; name?: string | null } | null
}

export function AppSidebar({
  shelves,
  loading,
  activeShelfId,
  onShelfSelect,
  onShelvesChange,
  totalBooks,
  collectionVisibility,
  onCollectionChange,
  user,
}: AppSidebarProps) {
  const router = useRouter()
  const { isMobile, setOpenMobile } = useSidebar()

  const [createOpen, setCreateOpen] = React.useState(false)
  const [renameShelf, setRenameShelf] = React.useState<Shelf | null>(null)
  const [shareShelf, setShareShelf] = React.useState<Shelf | null>(null)
  const [deleteShelf, setDeleteShelf] = React.useState<Shelf | null>(null)
  const [shareAll, setShareAll] = React.useState(false)
  const [shared, setShared] = React.useState<SharedWithMe | null>(null)

  React.useEffect(() => {
    api.sharedWithMe().then(setShared).catch(() => {})
  }, [])
  const sharedCount = (shared?.shelves.length ?? 0) + (shared?.collections.length ?? 0)

  const select = (id: string | null) => {
    onShelfSelect(id)
    if (isMobile) setOpenMobile(false)
  }

  const logout = () => {
    clearToken()
    router.replace("/")
  }

  return (
    <Sidebar variant="inset" collapsible="offcanvas">
      <SidebarHeader className="px-4 pt-5 pb-2">
        <div className="flex items-center gap-2.5 text-primary">
          <LibraryIcon className="size-6" />
          <span className="font-serif text-xl font-bold tracking-tight">Athenaeum</span>
        </div>
      </SidebarHeader>

      <SidebarContent className="px-2">
        <SidebarGroup>
          <SidebarMenu>
            <SidebarMenuItem>
              <SidebarMenuButton isActive={activeShelfId === null} onClick={() => select(null)} className="h-10 pr-14">
                {collectionVisibility !== "private" ? <VisibilityIcon visibility={collectionVisibility} /> : <BookOpen />}
                <span className="font-medium">All my books</span>
              </SidebarMenuButton>
              {totalBooks !== null ? <SidebarMenuBadge className="right-8">{totalBooks}</SidebarMenuBadge> : null}
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <SidebarMenuAction showOnHover aria-label="Options for all my books">
                    <MoreHorizontal />
                  </SidebarMenuAction>
                </DropdownMenuTrigger>
                <DropdownMenuContent side={isMobile ? "bottom" : "right"} align="start" className="w-52">
                  <DropdownMenuItem onClick={() => setShareAll(true)}>
                    <Share2 /> Share all my books…
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </SidebarMenuItem>
          </SidebarMenu>
        </SidebarGroup>

        <SidebarGroup>
          <SidebarGroupLabel className="text-[11px] font-semibold uppercase tracking-wider">Shelves</SidebarGroupLabel>
          <SidebarGroupAction title="New shelf" onClick={() => setCreateOpen(true)}>
            <Plus /> <span className="sr-only">New shelf</span>
          </SidebarGroupAction>
          <SidebarGroupContent>
            <SidebarMenu>
              {loading
                ? Array.from({ length: 3 }).map((_, i) => (
                    <SidebarMenuItem key={i}>
                      <SidebarMenuSkeleton showIcon />
                    </SidebarMenuItem>
                  ))
                : shelves.map((shelf) => (
                    <SidebarMenuItem key={shelf.id}>
                      <SidebarMenuButton
                        isActive={activeShelfId === shelf.id}
                        onClick={() => select(shelf.id)}
                        className="h-10 pr-14"
                        tooltip={shelf.name}
                      >
                        {shelf.visibility !== "private" ? <VisibilityIcon visibility={shelf.visibility} /> : <SquareLibrary />}
                        <span className="truncate font-medium">{shelf.name}</span>
                      </SidebarMenuButton>
                      <SidebarMenuBadge className="right-8">{shelf.book_count}</SidebarMenuBadge>
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <SidebarMenuAction showOnHover aria-label={`Options for ${shelf.name}`}>
                            <MoreHorizontal />
                          </SidebarMenuAction>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent side={isMobile ? "bottom" : "right"} align="start" className="w-52">
                          <DropdownMenuItem onClick={() => setShareShelf(shelf)}>
                            <Share2 /> Share…
                          </DropdownMenuItem>
                          <DropdownMenuItem onClick={() => setRenameShelf(shelf)}>
                            <Edit3 /> Rename
                          </DropdownMenuItem>
                          <DropdownMenuSeparator />
                          <DropdownMenuItem variant="destructive" onClick={() => setDeleteShelf(shelf)}>
                            <Trash2 /> Delete
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </SidebarMenuItem>
                  ))}
              {!loading && shelves.length === 0 ? (
                <li className="px-2 py-3 text-xs text-muted-foreground">
                  Sort books onto shelves, like &ldquo;Lent out&rdquo; or &ldquo;Sci-fi&rdquo;, and share them. A book can sit on many shelves.
                </li>
              ) : null}
              <SidebarMenuItem>
                <SidebarMenuButton onClick={() => setCreateOpen(true)} className="h-10 text-muted-foreground">
                  <Plus />
                  <span>New shelf</span>
                </SidebarMenuButton>
              </SidebarMenuItem>
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>

        {sharedCount ? (
          <SidebarGroup>
            <SidebarGroupLabel className="text-[11px] font-semibold uppercase tracking-wider">Shared with me</SidebarGroupLabel>
            <SidebarGroupContent>
              <SidebarMenu>
                {shared?.collections.map((c) => (
                  <SidebarMenuItem key={`c-${c.slug}`}>
                    <SidebarMenuButton asChild className="h-auto min-h-10 py-1.5" tooltip={c.name}>
                      <Link href={`/collection/${c.slug}`}>
                        <BookOpen />
                        <span className="min-w-0">
                          <span className="block truncate font-medium">{c.name}</span>
                          <span className="block truncate text-[11px] text-muted-foreground">All their books</span>
                        </span>
                      </Link>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                ))}
                {shared?.shelves.map((s) => (
                  <SidebarMenuItem key={`s-${s.slug}`}>
                    <SidebarMenuButton asChild className="h-auto min-h-10 py-1.5 pr-10" tooltip={`${s.name} · ${s.owner}`}>
                      <Link href={`/shelf/${s.slug}`}>
                        <Users />
                        <span className="min-w-0">
                          <span className="block truncate font-medium">{s.name}</span>
                          <span className="block truncate text-[11px] text-muted-foreground">from {s.owner}</span>
                        </span>
                      </Link>
                    </SidebarMenuButton>
                    <SidebarMenuBadge>{s.book_count}</SidebarMenuBadge>
                  </SidebarMenuItem>
                ))}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        ) : null}
      </SidebarContent>

      <SidebarFooter className="p-3">
        <div className="flex items-center gap-2 rounded-lg px-2 py-1.5">
          <div className="flex size-8 shrink-0 items-center justify-center rounded-full bg-primary text-xs font-semibold uppercase text-primary-foreground">
            {(user?.name || user?.email || "?").slice(0, 1)}
          </div>
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-medium">{user?.name || "Reader"}</p>
            <p className="truncate text-xs text-muted-foreground">{user?.email ?? ""}</p>
          </div>
          <ThemeToggle />
        </div>
        <Button variant="ghost" onClick={logout} className="justify-start gap-2 text-destructive hover:bg-destructive/10 hover:text-destructive">
          <LogOut className="size-4" /> Sign out
        </Button>
      </SidebarFooter>

      <CreateShelfDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        onCreated={(shelf) => {
          onShelvesChange()
          select(shelf.id)
        }}
      />
      <RenameShelfDialog shelf={renameShelf} onClose={() => setRenameShelf(null)} onSaved={onShelvesChange} />
      <ShareShelfDialog
        shelf={shareShelf}
        onClose={() => setShareShelf(null)}
        onChanged={(shelf) => {
          setShareShelf(shelf)
          onShelvesChange()
        }}
      />
      <ShareCollectionDialog open={shareAll} onClose={() => setShareAll(false)} onChanged={onCollectionChange} />
      <DeleteShelfDialog
        shelf={deleteShelf}
        onClose={() => setDeleteShelf(null)}
        onDeleted={(id) => {
          if (activeShelfId === id) onShelfSelect(null)
          onShelvesChange()
        }}
      />
    </Sidebar>
  )
}

// ---------------------------------------------------------------- dialogs
function CreateShelfDialog({
  open,
  onOpenChange,
  onCreated,
}: {
  open: boolean
  onOpenChange: (o: boolean) => void
  onCreated: (shelf: Shelf) => void
}) {
  const [name, setName] = React.useState("")
  const [visibility, setVisibility] = React.useState<Visibility>("private")
  const [busy, setBusy] = React.useState(false)

  React.useEffect(() => {
    if (open) {
      setName("")
      setVisibility("private")
    }
  }, [open])

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!name.trim()) return
    setBusy(true)
    try {
      const { shelf } = await api.createShelf(name.trim(), visibility)
      toast.success(`Created “${shelf.name}”`)
      onOpenChange(false)
      onCreated(shelf)
    } catch (err) {
      toast.error(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <form onSubmit={submit} className="grid gap-5">
          <DialogHeader>
            <DialogTitle>New shelf</DialogTitle>
            <DialogDescription>
              Shelves group your books. A book (or any of its copies) can be on as many shelves as you like.
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-2">
            <Label htmlFor="shelf-name">Name</Label>
            <Input
              id="shelf-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Favourites"
              maxLength={100}
              autoFocus
              required
            />
          </div>
          <div className="grid gap-2">
            <Label>Who can see it</Label>
            <div role="radiogroup" aria-label="Who can see it" className="grid grid-cols-3 gap-2">
              {(Object.keys(VISIBILITY_META) as Visibility[]).map((v) => {
                const meta = VISIBILITY_META[v]
                const Icon = meta.icon
                return (
                  <button
                    key={v}
                    type="button"
                    role="radio"
                    aria-checked={visibility === v}
                    onClick={() => setVisibility(v)}
                    className={cn(
                      "flex flex-col items-center gap-1 rounded-lg border px-2 py-2.5 text-center text-xs font-medium transition",
                      visibility === v ? "border-primary bg-primary/5 ring-1 ring-primary" : "text-muted-foreground hover:bg-muted",
                    )}
                  >
                    <Icon className="size-4" />
                    {{ private: "Private", restricted: "Invite only", public: "Public" }[v]}
                  </button>
                )
              })}
            </div>
            <p className="text-xs text-muted-foreground">
              {visibility === "restricted"
                ? "After creating it, use Share… to add the accounts that may open it."
                : visibility === "public"
                  ? "Anyone with the link can browse this shelf."
                  : "Only you can see it. You can share it later."}
            </p>
          </div>
          <DialogFooter>
            <Button type="submit" disabled={busy || !name.trim()} className="w-full sm:w-auto">
              {busy && <Loader2 className="size-4 animate-spin" />} Create shelf
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function RenameShelfDialog({
  shelf,
  onClose,
  onSaved,
}: {
  shelf: Shelf | null
  onClose: () => void
  onSaved: () => void
}) {
  const [name, setName] = React.useState("")
  const [busy, setBusy] = React.useState(false)
  React.useEffect(() => setName(shelf?.name ?? ""), [shelf])

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!shelf || !name.trim()) return
    setBusy(true)
    try {
      await api.updateShelf(shelf.id, { name: name.trim() })
      toast.success("Shelf renamed")
      onSaved()
      onClose()
    } catch (err) {
      toast.error(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={!!shelf} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <form onSubmit={submit} className="grid gap-5">
          <DialogHeader>
            <DialogTitle>Rename shelf</DialogTitle>
            <DialogDescription>Shared links keep working after a rename.</DialogDescription>
          </DialogHeader>
          <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={100} autoFocus required />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy || !name.trim() || name.trim() === shelf?.name}>
              {busy && <Loader2 className="size-4 animate-spin" />} Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function DeleteShelfDialog({
  shelf,
  onClose,
  onDeleted,
}: {
  shelf: Shelf | null
  onClose: () => void
  onDeleted: (id: string) => void
}) {
  const [countdown, setCountdown] = React.useState(3)
  const [busy, setBusy] = React.useState(false)

  React.useEffect(() => {
    if (!shelf) return
    setCountdown(3)
    const t = setInterval(() => setCountdown((c) => (c <= 1 ? (clearInterval(t), 0) : c - 1)), 1000)
    return () => clearInterval(t)
  }, [shelf])

  const confirm = async () => {
    if (!shelf) return
    setBusy(true)
    try {
      await api.deleteShelf(shelf.id)
      toast.success(`Deleted “${shelf.name}”`)
      onDeleted(shelf.id)
      onClose()
    } catch (err) {
      toast.error(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <AlertDialog open={!!shelf} onOpenChange={(o) => !o && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete “{shelf?.name}”?</AlertDialogTitle>
          <AlertDialogDescription>
            The shelf and its public link will be removed. The {shelf?.book_count ?? 0} book
            {shelf?.book_count === 1 ? "" : "s"} on it stay in <strong>All my books</strong>.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
          <Button variant="destructive" onClick={confirm} disabled={countdown > 0 || busy}>
            {busy && <Loader2 className="size-4 animate-spin" />}
            {countdown > 0 ? `Delete (${countdown})` : "Delete shelf"}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
