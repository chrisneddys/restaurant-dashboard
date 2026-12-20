import { after } from "next/server"
import { chatPrisma } from "@/lib/chat/prisma-chat"
import { getBusinessBrief, type BriefCard, type BusinessBrief } from "@/lib/chat/brief"
import { classify, guardSection, type StreamedSections } from "@/lib/counter/adapters/types"
import type { SectionData } from "@/lib/counter/section-data"

/**
 * "RIGHT NOW" ON THE ASK START SCREEN, SENT WITH THE PAGE.
 *
 * The three rows used to be fetched by the browser from `GET /api/chat/brief`
 * after the page had loaded and come alive, so they arrived one round trip
 * and one hydration later than everything around them, behind placeholder
 * rows. They ride the page's own stream now, like every other Counter
 * section: started when the page is requested, not awaited by it.
 *
 * Same source and same three items as that route (`rightNowItems` below is
 * the one mapping both use), so the two cannot disagree. It reads the cached
 * business brief the fast lane answers from; `accountId` is the tenancy
 * boundary and the brief is keyed and built by it.
 */
export type AskNowItem = BriefCard

export interface AskRightNowSections {
  rightNow: SectionData<AskNowItem[]>
}

/** The start screen's rows from a brief: its first three cards, six plain fields each. */
export function rightNowItems(brief: Pick<BusinessBrief, "cards">): AskNowItem[] {
  return brief.cards.slice(0, 3).map((c) => ({
    id: c.id,
    value: c.value,
    label: c.label,
    sub: c.sub,
    tone: c.tone,
    question: c.question,
  }))
}

export function getAskRightNowSectionPromises(input: {
  accountId: string
  ownerId: string
  /** The brief carries the P&L: owners only, as on `GET /api/chat/brief`. */
  allowed: boolean
}): StreamedSections<AskRightNowSections> {
  return {
    rightNow: guardSection(
      classify(
        async () => {
          if (!input.allowed) return []
          const { brief } = await getBusinessBrief(input.accountId, {
            ownerId: input.ownerId,
            ctx: { accountId: input.accountId, ownerId: input.ownerId, prisma: chatPrisma, activeTools: null },
            // A stale brief is rebuilt after the response, as in the route.
            background: (task) => {
              try {
                after(task)
              } catch {
                void task().catch(() => undefined)
              }
            },
          })
          return rightNowItems(brief)
        },
        {
          retryAction: "retryRightNow",
          isEmpty: (rows) => rows.length === 0,
          emptyReason: "no_match",
        },
      ),
      "retryRightNow",
    ),
  }
}
