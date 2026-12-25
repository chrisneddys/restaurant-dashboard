import type { HistoryCell, HistoryMonth, Pick } from "@/lib/checks/history-view"
import { pickOf } from "@/lib/checks/history-view"
import { ensure } from "./remote"

/**
 * The names things are kept under, which are also the route's addresses.
 * `account` is the account's first store, so one sign-in never meets what
 * another left behind in the same tab.
 */
const part = (name: string, q: Record<string, string>) => `${name}?${new URLSearchParams(q)}`

export const monthKey = (account: string, month: string) => part("month", { month, for: account })
export const photosKey = (account: string, month: string) => part("photos", { month, for: account })
export const searchKey = (account: string, month: string) => part("search", { month, for: account })
export const notesKey = (account: string) => part("notes", { for: account })
export const checkKey = (account: string, p: Pick) => part("check", { store: p.storeId, day: p.day, kind: p.kind, for: account })

export const chatsKey = (account: string, storeId: string, kind: string) => part("chats", { store: storeId, kind, for: account })

/** Told that nothing was done, the route reads the schedule at the same time. */
export const checkExtra = (c: HistoryCell | null) => (c?.word === "Missed" ? "&missed=1" : "")

export function reachCheck(m: HistoryMonth, c: HistoryCell) {
  void ensure(checkKey(m.stores[0].id, pickOf(m, c)), undefined, checkExtra(c))
}
