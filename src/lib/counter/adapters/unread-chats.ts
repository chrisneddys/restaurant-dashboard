import { logger } from "@/lib/logger"
import { loadUnreadChats, type UnreadChats } from "@/lib/checks/messages"
import { CHECK_LABEL } from "@/lib/checks/time"
import { shortStoreName } from "@/lib/checks/names"
import type { UnreadCount } from "@/lib/counter/unread-chats"

/** The newest crew message not opened yet, worded for Overview's line, with the way to it. */
export type CrewWrote = UnreadCount & { latest: { who: string; where: string; text: string; href: string } | null }

/**
 * Crew messages this owner has not opened: the count on Store checks and
 * Overview's one line. Never fails: a badge is not worth a broken page.
 */
export async function getCrewWrote(opts: { accountId: string; userId: string }): Promise<CrewWrote> {
  let r: UnreadChats = { count: 0, latest: null }
  try {
    r = await loadUnreadChats(opts)
  } catch (err) {
    logger.error("[checks.messages] unread count failed", err)
  }
  const m = r.latest
  return {
    count: r.count,
    at: Date.now(),
    latest: m
      ? {
          who: m.by,
          where: `${shortStoreName(m.store)} · ${CHECK_LABEL[m.kind].en}`,
          text: m.text || "Sent a photo",
          href: `/dashboard/checks?check=${m.storeId}~now~${m.kind}&tab=messages`,
        }
      : null,
  }
}

export async function getUnreadCount(opts: { accountId: string; userId: string }): Promise<UnreadCount> {
  const { count, at } = await getCrewWrote(opts)
  return { count, at }
}
