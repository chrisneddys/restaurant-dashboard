import { NextRequest, NextResponse } from "next/server"
import { z } from "zod"
import { rateLimit } from "@/lib/rate-limit"
import { findStoreByCode } from "@/lib/checks/crew"
import { countCrewFromPass } from "@/lib/checks/count"
import { COUNT_CLOSED, WEEK_DONE, fileCount } from "@/lib/inventory/count-core"
import { REFUSALS } from "@/lib/inventory/count-refusals"

/**
 * Files the crew's open count to the week just ended or to this week: the
 * banner's "No, this is for this week" and back (`fileCount`). Answers the
 * week the count is now for. Only a count at the pass's own store is reached.
 */
const WEEK_LIMIT = { limit: 20, windowMs: 60_000, identifyBy: "ip" as const }

const Body = z.object({ pass: z.string().min(1), countId: z.string().min(1), week: z.enum(["previous", "current"]) })

export async function POST(request: NextRequest, { params }: { params: Promise<{ code: string }> }) {
  const limited = await rateLimit(request, WEEK_LIMIT)
  if (limited) return limited
  const { code } = await params
  const store = await findStoreByCode(code)
  if (!store) return NextResponse.json({ error: REFUSALS.linkGone }, { status: 404 })

  const parsed = Body.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return NextResponse.json({ error: REFUSALS.notThrough }, { status: 400 })
  const crew = await countCrewFromPass(store, parsed.data.pass)
  if (!crew) return NextResponse.json({ error: REFUSALS.pinTimedOut }, { status: 401 })

  try {
    const r = await fileCount({ accountId: store.accountId, storeId: store.id }, parsed.data.countId, parsed.data.week)
    if (!r.ok) {
      return NextResponse.json({ error: r.error, closed: r.error === COUNT_CLOSED, weekDone: r.error === WEEK_DONE }, { status: 409 })
    }
    return NextResponse.json({ ok: true, week: r.week })
  } catch (err) {
    console.error("[crew count week]", err)
    return NextResponse.json({ error: REFUSALS.tryAgain }, { status: 500 })
  }
}
