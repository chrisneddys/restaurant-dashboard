import { permanentRedirect } from "next/navigation"

/**
 * The inventory page's first address. It is `/checks/<code>/inventory` now
 * (the owner's word for it, 2026-12-06); links already sent keep working.
 */
export default async function Page({ params }: { params: Promise<{ code: string }> }) {
  const { code } = await params
  permanentRedirect(`/checks/${encodeURIComponent(code)}/inventory`)
}
