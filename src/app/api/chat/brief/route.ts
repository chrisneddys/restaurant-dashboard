import { NextResponse, after } from "next/server"
import { getServerSession } from "next-auth"
import { authOptions, hasOwnerAccess } from "@/lib/auth"
import { rateLimit, RATE_LIMIT_TIERS } from "@/lib/rate-limit"
import { chatPrisma } from "@/lib/chat/prisma-chat"
import { getBusinessBrief, type BriefCard } from "@/lib/chat/brief"
import { logger } from "@/lib/logger"

/**
 * GET /api/chat/brief — the three live facts the chat start screen opens on.
 *
 * CONTRACT (another surface codes against it; do not change its shape):
 *
 *   { asOf: string /* ISO *\/, items: Array<{ id: string; value: string; label: string;
 *     sub: string; tone: "good" | "bad" | "neutral"; question: string }> }
 *
 * Three items when the account has the data for them, fewer otherwise.
 * `question` is what tapping the item should ask.
 *
 * It reads the same cached business brief the fast lane answers from, so
 * opening the chat also warms the brief the first question will need.
 * Session-authenticated and scoped by the session's `accountId`; owner-only,
 * like `POST /api/chat`, because the brief carries the P&L.
 */
export const maxDuration = 30

export interface ChatBriefResponse {
  asOf: string
  items: BriefCard[]
}

export async function GET(req: Request) {
  const session = await getServerSession(authOptions)
  if (!session?.user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  if (!hasOwnerAccess(session.user.role)) {
    return NextResponse.json({ error: "Chat is owner-only for now" }, { status: 403 })
  }
  const limited = await rateLimit(req, RATE_LIMIT_TIERS.moderate)
  if (limited) return limited

  const accountId = session.user.accountId
  try {
    const { brief, state, waitedMs } = await getBusinessBrief(accountId, {
      ownerId: session.user.id,
      ctx: { accountId, ownerId: session.user.id, prisma: chatPrisma, activeTools: null },
      background: (task) => {
        try {
          after(task)
        } catch {
          void task().catch(() => undefined)
        }
      },
    })
    const body: ChatBriefResponse = {
      asOf: brief.asOf,
      items: brief.cards.slice(0, 3).map((c) => ({
        id: c.id,
        value: c.value,
        label: c.label,
        sub: c.sub,
        tone: c.tone,
        question: c.question,
      })),
    }
    return NextResponse.json(body, {
      headers: {
        "Cache-Control": "private, no-store",
        "x-brief-state": state,
        "x-brief-ms": String(waitedMs),
      },
    })
  } catch (err) {
    logger.error("[chat-brief] GET failed", err)
    return NextResponse.json({ error: "brief_unavailable" }, { status: 503 })
  }
}
