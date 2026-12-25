import { getAccountStores } from "@/lib/account-stores"
import { parseIsoDay } from "@/lib/counter/date-range"
import { loadCheckDetail } from "@/lib/checks/history-check"
import { loadOwnerChats, nextCheckDay, writesToLabel } from "@/lib/checks/messages"
import { loadHistoryMonth } from "@/lib/checks/history-month"
import { loadNotesToFix, loadPhotoMonth, loadSearchMonth } from "@/lib/checks/history-more"
import { findCell, hasDetail, isMonth, monthOf, resolvePick, type CheckDetail, type HistoryAsk, type HistoryChats, type HistoryMonth, type HistoryNote } from "@/lib/checks/history-view"
import { todayLA, type CheckKindName } from "@/lib/checks/time"
import type { SectionData } from "@/lib/counter/section-data"
import { classify, guardSection, type StreamedSections } from "./types"

/**
 * Store checks, History. The page carries a light month, the notes still to
 * fix and the one check it opens on; every other check, month, the photo wall
 * and the search are read by `loadHistoryPart` when someone reaches for them.
 */

export type HistoryPageData = {
  month: HistoryMonth
  notes: HistoryNote[]
  /** The check on show when the page opens. */
  first: CheckDetail | null
}

export type HistoryPageSections = { history: SectionData<HistoryPageData> }

export type HistoryPageQuery = { store?: string; day?: string; kind?: string; at?: string; month?: string }

const one = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null)

/** The month an address asks for: its check's, else the one named, else this one. Never one still to come. */
export function askedMonth(q: HistoryPageQuery, now: Date): string {
  const current = monthOf(todayLA(now))
  const day = one(q.day)
  const asked = day && parseIsoDay(day) ? monthOf(day) : isMonth(q.month) ? q.month : current
  return asked > current || !isMonth(asked) ? current : asked
}

export function getChecksHistoryPageSectionPromises(opts: { accountId: string; query: HistoryPageQuery; now?: Date }): StreamedSections<HistoryPageSections> {
  const now = opts.now ?? new Date()
  const { accountId, query } = opts
  return {
    history: guardSection(
      classify(
        async () => {
          const [month, notes] = await Promise.all([loadHistoryMonth({ accountId, month: askedMonth(query, now), now }), loadNotesToFix({ accountId, now })])
          const ask: HistoryAsk = { store: one(query.store), at: one(query.at), day: one(query.day), kind: one(query.kind) }
          const pick = resolvePick(month, ask)
          const cell = findCell(month, pick)
          const first = pick && cell && hasDetail(cell) ? await loadCheckDetail({ accountId, ...pick, now, missed: cell.word === "Missed" }) : null
          return { month, notes, first }
        },
        { retryAction: "checks.history", isEmpty: (d) => d.month.stores.length === 0, emptyReason: "no_stores" },
      ),
      "checks.history",
    ),
  }
}

/** One piece of History, for the page's own small route. Null when there is no such thing on this account. */
export async function loadHistoryPart(part: string, q: URLSearchParams, user: { id: string; accountId: string }, now = new Date()): Promise<object | null> {
  const { accountId } = user
  if (part === "check") {
    const storeId = q.get("store")
    const day = q.get("day")
    const kind = q.get("kind")
    if (!storeId || !day || !parseIsoDay(day) || (kind !== "MORNING" && kind !== "EVENING")) return null
    return loadCheckDetail({ accountId, storeId, day, kind: kind satisfies CheckKindName, now, missed: q.get("missed") === "1" })
  }
  if (part === "chats") {
    const storeId = q.get("store")
    const kind = q.get("kind")
    const stores = await getAccountStores(accountId)
    if (!stores.some((s) => s.id === storeId) || !storeId || (kind !== "MORNING" && kind !== "EVENING")) return null
    // Every conversation, not only this one: the menu's count of unread messages is all of them.
    const [chats, day] = await Promise.all([
      loadOwnerChats({ accountId, userId: user.id, storeIds: stores.map((s) => s.id), now }),
      nextCheckDay({ id: storeId, accountId }, kind, now),
    ])
    return { chats, to: { day, label: writesToLabel(kind, day, todayLA(now)) }, asOf: now.getTime() } satisfies HistoryChats
  }
  const month = q.get("month")
  if (!isMonth(month)) return null
  if (part === "month") return loadHistoryMonth({ accountId, month, now })
  if (part === "photos") return loadPhotoMonth({ accountId, month, now })
  if (part === "search") return loadSearchMonth({ accountId, month, now })
  return null
}
