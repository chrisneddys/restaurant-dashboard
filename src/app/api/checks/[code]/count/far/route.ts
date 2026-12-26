import { NextRequest, NextResponse } from "next/server"
import { z } from "zod"
import { logger } from "@/lib/logger"
import { rateLimit } from "@/lib/rate-limit"
import { findStoreByCode } from "@/lib/checks/crew"
import { countCrewFromPass } from "@/lib/checks/count"
import { farOnCount } from "@/lib/checks/count-help"
import { REFUSALS } from "@/lib/inventory/count-refusals"

/**
 * Whether the item just saved reads far from last time: "less", "more" or
 * null, never an amount (`farOnCount`). Asked after the save and never waited
 * for, so a phone with no signal simply is not told.
 */
const FAR_LIMIT = { limit: 120, windowMs: 60_000, identifyBy: "ip" as const }

const Body = z.object({ pass: z.string().min(1), countId: z.string().min(1), countItemId: z.string().min(1) })

export async function POST(request: NextRequest, { params }: { params: Promise<{ code: string }> }) {
  const limited = await rateLimit(request, FAR_LIMIT)
  if (limited) return limited
  const { code } = await params
  const store = await findStoreByCode(code)
  if (!store) return NextResponse.json({ error: REFUSALS.linkGone }, { status: 404 })
  const parsed = Body.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return NextResponse.json({ error: REFUSALS.notThrough }, { status: 400 })
  if (!(await countCrewFromPass(store, parsed.data.pass))) return NextResponse.json({ error: REFUSALS.pinTimedOut }, { status: 401 })
  try {
    return NextResponse.json({ far: await farOnCount(store, parsed.data.countId, parsed.data.countItemId) })
  } catch (err) {
    logger.error("[crew count far] failed", err)
    return NextResponse.json({ far: null })
  }
}
