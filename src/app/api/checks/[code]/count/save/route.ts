import { NextRequest, NextResponse } from "next/server"
import { z } from "zod"
import { prisma } from "@/lib/prisma"
import { rateLimit } from "@/lib/rate-limit"
import { findStoreByCode } from "@/lib/checks/crew"
import { countCrewFromPass } from "@/lib/checks/count"
import { COUNT_CLOSED, COUNT_MOVED, WEEK_DONE, openCount, saveCountStop } from "@/lib/inventory/count-core"
import { REFUSALS } from "@/lib/inventory/count-refusals"
import { MAX_LAYERS } from "@/lib/counter/count-layers"

/**
 * One item of the crew count, saved the moment it is entered. A phone's first
 * save opens this week's count for the store (or joins the one already open),
 * so there is no separate "start" to forget; every later save names that count.
 *
 * The pass names the store; the count and the item are both reached through
 * it, so a pass for one store cannot write to another store's count.
 */
export const maxDuration = 30

const SAVE_LIMIT = { limit: 120, windowMs: 60_000, identifyBy: "ip" as const }

const Values = z.array(z.number().min(0).max(1_000_000)).max(MAX_LAYERS)

const Body = z.object({
  pass: z.string().min(1),
  /** The count this phone is working on. Absent on its first save, which opens or joins one. */
  countId: z.string().min(1).nullish(),
  countItemId: z.string().min(1),
  /** The numbers per box; null takes the item back to "not counted" (Undo). */
  values: Values.nullable(),
  /** What the phone believes is saved (null: nothing). With it the save only lands on that, once. */
  was: Values.nullish(),
  /** Names one tap, so the same request arriving twice is applied once. */
  requestId: z.string().min(8).max(64).optional(),
  /** This phone's earlier requests for this item that got no answer: a number one of them left is its own (`saveCountStop`). */
  unanswered: z.array(z.string().min(8).max(64)).max(8).optional(),
  /** On the first save only: the week picked on the banner ("No, this is for this week"). Left out, the rule decides. */
  week: z.enum(["previous", "current"]).nullish(),
})

export async function POST(request: NextRequest, { params }: { params: Promise<{ code: string }> }) {
  const limited = await rateLimit(request, SAVE_LIMIT)
  if (limited) return limited
  const { code } = await params
  const store = await findStoreByCode(code)
  if (!store) return NextResponse.json({ error: REFUSALS.linkGone }, { status: 404 })

  const parsed = Body.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return NextResponse.json({ error: REFUSALS.notThrough }, { status: 400 })
  const crew = await countCrewFromPass(store, parsed.data.pass)
  if (!crew) return NextResponse.json({ error: REFUSALS.pinTimedOut }, { status: 401 })

  try {
    let countId = parsed.data.countId ?? null
    if (!countId) {
      // Crew have no account, and a count has always named a user: the store's owner.
      const owner = await prisma.store.findFirst({
        where: { id: store.id, accountId: store.accountId },
        select: { ownerId: true },
      })
      if (!owner) return NextResponse.json({ error: REFUSALS.linkGone }, { status: 404 })
      const opened = await openCount({
        storeId: store.id,
        accountId: store.accountId,
        userId: owner.ownerId,
        crewMemberId: crew.id,
        choice: parsed.data.week ?? null,
      })
      if ("weekDone" in opened) return NextResponse.json({ error: WEEK_DONE, weekDone: true }, { status: 409 })
      countId = opened.id
    }
    // A phone that already holds a count saves into that one or not at all.
    // Opening a new one here would quietly start a second count after the
    // first was sent, holding only whatever this phone saved next.
    const r = await saveCountStop(
      { accountId: store.accountId, storeId: store.id },
      { countId, countItemId: parsed.data.countItemId, values: parsed.data.values, ...(parsed.data.was !== undefined ? { was: parsed.data.was } : {}), ...(parsed.data.requestId ? { requestId: parsed.data.requestId } : {}), ...(parsed.data.unanswered?.length ? { unanswered: parsed.data.unanswered } : {}) },
    )
    if (!r.ok) {
      return NextResponse.json({ error: r.error, closed: r.error === COUNT_CLOSED, moved: r.error === COUNT_MOVED }, { status: 409 })
    }
    return NextResponse.json({ ok: true, countId })
  } catch (err) {
    console.error("[crew count save]", err)
    return NextResponse.json({ error: REFUSALS.saveFailed }, { status: 500 })
  }
}
