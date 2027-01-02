import { NextRequest, NextResponse } from "next/server"
import { revalidatePath } from "next/cache"
import { z } from "zod"
import { rateLimit } from "@/lib/rate-limit"
import { findStoreByCode } from "@/lib/checks/crew"
import { countCrewFromPass } from "@/lib/checks/count"
import { CHANGE_CLOSED, COUNT_MOVED, changeSentCount } from "@/lib/inventory/count-core"
import { REFUSALS } from "@/lib/inventory/count-refusals"
import { MAX_LAYERS } from "@/lib/counter/count-layers"

/**
 * Changes one item on this week's count after it was sent: someone found two
 * more cases an hour later. Anyone the owner switched on for inventory at
 * this store may, until the count's week turns over; the change is recorded
 * with who, when, why and the before and after (`changeSentCount`). It never
 * opens a new count.
 *
 * The pass names the store, and the count is reached only through it.
 */
export const maxDuration = 30

const CHANGE_LIMIT = { limit: 60, windowMs: 60_000, identifyBy: "ip" as const }

const Values = z.array(z.number().min(0).max(1_000_000)).max(MAX_LAYERS)
const Body = z.object({
  pass: z.string().min(1),
  countId: z.string().min(1),
  countItemId: z.string().min(1),
  values: Values,
  /** What the sent count showed on this phone (null: the item was not counted). */
  was: Values.nullable(),
  why: z.enum(["more", "wrong"]),
  /** Names one tap, so the same request arriving twice records one change. */
  requestId: z.string().min(8).max(64).optional(),
  /** This phone's earlier requests for this item that got no answer: a number one of them left is its own (`saveCountStop`). */
  unanswered: z.array(z.string().min(8).max(64)).max(8).optional(),
})

export async function POST(request: NextRequest, { params }: { params: Promise<{ code: string }> }) {
  const limited = await rateLimit(request, CHANGE_LIMIT)
  if (limited) return limited
  const { code } = await params
  const store = await findStoreByCode(code)
  if (!store) return NextResponse.json({ error: REFUSALS.linkGone }, { status: 404 })

  const parsed = Body.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return NextResponse.json({ error: REFUSALS.notThrough }, { status: 400 })
  const crew = await countCrewFromPass(store, parsed.data.pass)
  if (!crew) return NextResponse.json({ error: REFUSALS.pinTimedOut }, { status: 401 })

  try {
    const { pass: _pass, ...change } = parsed.data
    const r = await changeSentCount({ accountId: store.accountId, storeId: store.id }, { name: crew.name, crewMemberId: crew.id }, change)
    if (!r.ok) {
      return NextResponse.json({ error: r.error, closed: r.error === CHANGE_CLOSED, moved: r.error === COUNT_MOVED }, { status: 409 })
    }
    // The finished count feeds on-hand on the owner's Inventory pages.
    revalidatePath("/dashboard/count", "layout")
    revalidatePath("/m/count", "layout")
    return NextResponse.json({ ok: true })
  } catch (err) {
    console.error("[crew count change]", err)
    return NextResponse.json({ error: REFUSALS.saveFailed }, { status: 500 })
  }
}
