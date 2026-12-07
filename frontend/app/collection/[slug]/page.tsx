import type { Metadata } from "next"
import { PublicPage } from "@/components/public-page"
import { publicMetadata } from "@/lib/public-meta"

type Props = { params: Promise<{ slug: string }> }

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params
  return publicMetadata("collection", slug)
}

export default async function PublicCollectionPage({ params }: Props) {
  const { slug } = await params
  return <PublicPage kind="collection" slug={slug} />
}
