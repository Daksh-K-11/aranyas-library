import type { Metadata } from "next"

const API = (process.env.NEXT_PUBLIC_API_BASE_URL || "http://localhost:8000").replace(/\/+$/, "")

/** Page title / link preview for a public shelf or collection. */
export async function publicMetadata(kind: "shelf" | "collection", slug: string): Promise<Metadata> {
  const noun = kind === "shelf" ? "shelf" : "collection"
  try {
    const res = await fetch(`${API}/public/${kind}/${encodeURIComponent(slug)}/meta`, {
      next: { revalidate: 300 },
      signal: AbortSignal.timeout(4000),
    })
    if (res.ok) {
      const meta = (await res.json()) as { name: string; book_count: number }
      const description = `${meta.book_count} book${meta.book_count === 1 ? "" : "s"} in this shared ${noun}.`
      return {
        title: meta.name,
        description,
        openGraph: { title: meta.name, description, type: "website" },
        robots: { index: false, follow: false },
      }
    }
  } catch {
    // Backend may be cold-starting. The page still renders client-side.
  }
  return { title: `Shared ${noun}`, robots: { index: false, follow: false } }
}
