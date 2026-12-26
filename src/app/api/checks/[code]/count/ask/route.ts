import { NextRequest, NextResponse } from "next/server"
import { z } from "zod"
import { logger } from "@/lib/logger"
import { rateLimit } from "@/lib/rate-limit"
import { findStoreByCode } from "@/lib/checks/crew"
import { countCrewFromPass } from "@/lib/checks/count"
import { askForMore } from "@/lib/checks/count-help"
import { REFUSALS } from "@/lib/inventory/count-refusals"

/** "Ask for more", after an item is entered as none left: it goes on the owner's "Crew say you need" (`askForMore`). */
const ASK_LIMIT = { limit: 30, windowMs: 60_000, identifyBy: "ip" as const }

const Body = z.object({ pass: z.string().min(1), countItemId: z.string().min(1) })

export async function POST(request: NextRequest, { params }: { params: Promise<{ code: string }> }) {
  const limited = await rateLimit(request, ASK_LIMIT)
  if (limited) return limited
  const { code } = await params
  const store = await findStoreByCode(code)
  if (!store) return NextResponse.json({ error: REFUSALS.linkGone }, { status: 404 })
  const parsed = Body.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return NextResponse.json({ error: REFUSALS.notThrough }, { status: 400 })
  const crew = await countCrewFromPass(store, parsed.data.pass)
  if (!crew) return NextResponse.json({ error: REFUSALS.pinTimedOut }, { status: 401 })
  try {
    if (!(await askForMore(store, crew.name, parsed.data.countItemId))) return NextResponse.json({ error: REFUSALS.itemGone }, { status: 409 })
    return NextResponse.json({ ok: true })
  } catch (err) {
    logger.error("[crew count ask] failed", err)
    return NextResponse.json({ error: REFUSALS.tryAgain }, { status: 500 })
  }
}
