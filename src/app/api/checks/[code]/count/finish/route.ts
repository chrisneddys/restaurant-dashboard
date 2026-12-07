import { NextRequest, NextResponse } from "next/server"
import { revalidatePath } from "next/cache"
import { z } from "zod"
import { rateLimit } from "@/lib/rate-limit"
import { findStoreByCode } from "@/lib/checks/crew"
import { countCrewFromPass } from "@/lib/checks/count"
import { COUNT_CLOSED, WEEK_DONE, closeCount } from "@/lib/inventory/count-core"

/**
 * Finishes the crew count: the same close an owner's "Finish" runs, so it
 * becomes the starting point for next week and the owner's Inventory pages
 * re-read. Only a count at the pass's own store can be closed.
 */
export const maxDuration = 60

const FINISH_LIMIT = { limit: 10, windowMs: 60_000, identifyBy: "ip" as const }

const Body = z.object({ pass: z.string().min(1), countId: z.string().min(1) })

export async function POST(request: NextRequest, { params }: { params: Promise<{ code: string }> }) {
  const limited = await rateLimit(request, FINISH_LIMIT)
  if (limited) return limited
  const { code } = await params
  const store = await findStoreByCode(code)
  if (!store) return NextResponse.json({ error: "This link is no longer in use." }, { status: 404 })

  const parsed = Body.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return NextResponse.json({ error: "That didn't come through. Try again." }, { status: 400 })
  const crew = await countCrewFromPass(store, parsed.data.pass)
  if (!crew) return NextResponse.json({ error: "Your PIN has timed out. Enter it again." }, { status: 401 })

  try {
    const r = await closeCount({ accountId: store.accountId, storeId: store.id }, parsed.data.countId)
    if (!r.ok) {
      return NextResponse.json(
        { error: r.error, closed: r.error === COUNT_CLOSED, weekDone: r.error === WEEK_DONE },
        { status: 409 },
      )
    }
    revalidatePath("/dashboard/count", "layout")
    revalidatePath("/m/count", "layout")
    return NextResponse.json({ ok: true })
  } catch (err) {
    console.error("[crew count finish]", err)
    return NextResponse.json({ error: "That didn't finish. Try again." }, { status: 500 })
  }
}
