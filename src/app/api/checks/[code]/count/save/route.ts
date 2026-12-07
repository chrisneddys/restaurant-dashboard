import { NextRequest, NextResponse } from "next/server"
import { z } from "zod"
import { prisma } from "@/lib/prisma"
import { rateLimit } from "@/lib/rate-limit"
import { findStoreByCode } from "@/lib/checks/crew"
import { countCrewFromPass } from "@/lib/checks/count"
import { openCount, saveCountStop } from "@/lib/inventory/count-core"

/**
 * One item of the crew count, saved the moment it is entered. The first save
 * opens this week's count for the store (or joins the one already open), so
 * there is no separate "start" to forget.
 *
 * The pass names the store; the count and the item are both reached through
 * it, so a pass for one store cannot write to another store's count.
 */
export const maxDuration = 30

const SAVE_LIMIT = { limit: 120, windowMs: 60_000, identifyBy: "ip" as const }

const Body = z.object({
  pass: z.string().min(1),
  countItemId: z.string().min(1),
  values: z.array(z.number().min(0).max(1_000_000)).max(4),
})

export async function POST(request: NextRequest, { params }: { params: Promise<{ code: string }> }) {
  const limited = await rateLimit(request, SAVE_LIMIT)
  if (limited) return limited
  const { code } = await params
  const store = await findStoreByCode(code)
  if (!store) return NextResponse.json({ error: "This link is no longer in use." }, { status: 404 })

  const parsed = Body.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return NextResponse.json({ error: "That didn't come through. Try again." }, { status: 400 })
  const crew = await countCrewFromPass(store, parsed.data.pass)
  if (!crew) return NextResponse.json({ error: "Your PIN has timed out. Enter it again." }, { status: 401 })

  // Crew have no account, and a count has always named a user: the store's owner.
  const owner = await prisma.store.findFirst({
    where: { id: store.id, accountId: store.accountId },
    select: { ownerId: true },
  })
  if (!owner) return NextResponse.json({ error: "This link is no longer in use." }, { status: 404 })

  try {
    const count = await openCount({ storeId: store.id, userId: owner.ownerId, crewMemberId: crew.id })
    const r = await saveCountStop(
      { accountId: store.accountId, storeId: store.id },
      { countId: count.id, countItemId: parsed.data.countItemId, values: parsed.data.values },
    )
    if (!r.ok) return NextResponse.json({ error: r.error }, { status: 409 })
    return NextResponse.json({ ok: true, countId: count.id })
  } catch (err) {
    console.error("[crew count save]", err)
    return NextResponse.json({ error: "That didn't save. Try again." }, { status: 500 })
  }
}
