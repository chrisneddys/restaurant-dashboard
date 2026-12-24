import { NextRequest, NextResponse } from "next/server"
import { getServerSession } from "next-auth"
import { authOptions, hasOwnerAccess } from "@/lib/auth"
import { loadHistoryPart } from "@/lib/counter/adapters/checks-history"
import { logger } from "@/lib/logger"
import { rateLimit, RATE_LIMIT_TIERS } from "@/lib/rate-limit"

const NO_STORE = { "Cache-Control": "no-store" }
const no = (error: string, status: number) => NextResponse.json({ error }, { status, headers: NO_STORE })

/**
 * The pieces of Store checks > History the page asks for as someone moves
 * around it: `check` (one check in full), `month` (another month's calendar),
 * `photos` and `search` (a month of each), `chats` (the conversations). Owners of the account only; the
 * page keeps what it got, so nothing here is asked for twice in a sitting.
 */
export async function GET(request: NextRequest, { params }: { params: Promise<{ part: string }> }) {
  const limited = await rateLimit(request, RATE_LIMIT_TIERS.beacon)
  if (limited) return limited

  const session = await getServerSession(authOptions)
  if (!session?.user) return no("Unauthorized", 401)
  if (!hasOwnerAccess(session.user.role)) return no("Forbidden", 403)

  const { part } = await params
  try {
    const found = await loadHistoryPart(part, new URL(request.url).searchParams, session.user)
    return found ? NextResponse.json(found, { headers: NO_STORE }) : no("Not found", 404)
  } catch (err) {
    logger.error("[checks-history] read failed", err)
    return no("Could not load", 500)
  }
}
