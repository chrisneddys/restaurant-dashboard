import { NextRequest, NextResponse } from "next/server"
import { rateLimit } from "@/lib/rate-limit"
import { findStoreByCode } from "@/lib/checks/crew"
import { countCrewFromPass, loadCrewCount } from "@/lib/checks/count"

/**
 * The blind count list again, for a phone that already holds a count pass
 * (a reload of the list, or a second person joining the same count). POST,
 * because the pass travels in the body like every other crew write.
 */
const STATE_LIMIT = { limit: 60, windowMs: 60_000, identifyBy: "ip" as const }

export async function POST(request: NextRequest, { params }: { params: Promise<{ code: string }> }) {
  const limited = await rateLimit(request, STATE_LIMIT)
  if (limited) return limited
  const { code } = await params
  const store = await findStoreByCode(code)
  if (!store) return NextResponse.json({ error: "This link is no longer in use." }, { status: 404 })
  const body = (await request.json().catch(() => null)) as { pass?: unknown } | null
  const crew = await countCrewFromPass(store, typeof body?.pass === "string" ? body.pass : "")
  if (!crew) return NextResponse.json({ error: "Your PIN has timed out. Enter it again." }, { status: 401 })
  return NextResponse.json({ view: await loadCrewCount(store) }, { headers: { "Cache-Control": "no-store" } })
}
