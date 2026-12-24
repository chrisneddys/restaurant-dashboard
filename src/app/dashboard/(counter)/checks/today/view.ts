"use client"

import { useCallback, useState } from "react"
import { useSearchParams } from "next/navigation"
import { extraSectionName, messageText, type CheckChatMessage, type OwnerCheckChat } from "@/lib/checks/message-types"
import { shortStoreName } from "@/lib/checks/names"
import type { CellView, TaskLine, TaskSection, TodayData } from "@/lib/counter/adapters/checks"

/**
 * What Store checks Today is showing: the picked check, its tab and the day,
 * kept in the URL so a reload, Back and a sent link land in the same place.
 * Everything here reads the week that is already loaded, so a pick never waits
 * for the server.
 */

export type Kind = CellView["kind"]
export type Store = TodayData["stores"][number]
export type Pick = { storeId: string; day: string; kind: string }
export type Tab = "tasks" | "messages" | "photos" | "activity"
const TABS: Tab[] = ["tasks", "messages", "photos", "activity"]

/** `?check=<storeId>~<day>~<kind>`; a day of "now" is the check going at the moment. */
export type View = { check: Pick | null; tab: Tab | null; day: string | null }

export function readView(params: { get(k: string): string | null }): View {
  const [storeId, day, kind] = (params.get("check") ?? "").split("~")
  return {
    check: storeId && day && kind ? { storeId, day, kind } : null,
    tab: TABS.find((t) => t === params.get("tab")) ?? null,
    day: params.get("day"),
  }
}

/** The address of `view` on the page `href` is on, its other parameters kept. */
export function viewHref(href: string, view: View): string {
  const url = new URL(href)
  const put = (k: string, v: string | null) => (v ? url.searchParams.set(k, v) : url.searchParams.delete(k))
  put("check", view.check ? `${view.check.storeId}~${view.check.day}~${view.check.kind}` : null)
  put("tab", view.tab && view.tab !== "tasks" ? view.tab : null)
  put("day", view.day)
  // `~` is safe in a query and reads better than %7E in a sent link.
  return url.pathname + url.search.replace(/%7E/g, "~") + url.hash
}

/**
 * The view, in state so a tap shows at once, and in the URL by
 * `history.replaceState`, which the router follows without a server trip.
 * `push` adds a history entry instead, so the phone's Back closes a check.
 */
export function useChecksView(): [View, (next: View, push?: boolean) => void] {
  const params = useSearchParams()
  const [view, setView] = useState(() => readView(params))
  // Back, Forward or a link changed the address. Read from the window: the
  // router's copy can be one quick tap behind it.
  const [at, setAt] = useState(params)
  if (at !== params) {
    setAt(params)
    const now = typeof window === "undefined" ? view : readView(new URLSearchParams(window.location.search))
    if (JSON.stringify(now) !== JSON.stringify(view)) setView(now)
  }
  const go = useCallback((next: View, push = false) => {
    setView(next)
    const href = viewHref(window.location.href, next)
    if (push) window.history.pushState({ ckOpen: true }, "", href)
    else window.history.replaceState(window.history.state, "", href)
  }, [])
  return [view, go]
}

/** One check, found from a pick: its store, cell and conversation. */
export type Picked = { store: Store; name: string; label: string; index: number; kind: Kind; cell: CellView; day: string }

export function findCheck(data: TodayData, pick: Pick | null): Picked | null {
  if (!pick) return null
  const store = data.stores.find((s) => s.id === pick.storeId)
  const index = data.columns.findIndex((c) => c.kind === pick.kind)
  if (!store || index < 0) return null
  const cell = pick.day === "now" ? store.cells[index] : store.week.find((w) => w.day === pick.day)?.cells[index]
  return cell ? { store, name: shortStoreName(store.name), label: data.columns[index].label, index, kind: cell.kind, cell, day: cell.day } : null
}

export const pickOf = (p: Picked): Pick => ({ storeId: p.store.id, day: p.day, kind: p.kind })

/** The check a desk page opens on: one going now, else the first store's. */
export function firstPick(data: TodayData, day?: string): Pick | null {
  const open = data.stores.filter((s) => !s.preOpen)
  const cells = open.flatMap((s) =>
    [...(day ? (s.week.find((w) => w.day === day)?.cells ?? []) : s.cells)].reverse().flatMap((c) => (c ? [{ storeId: s.id, day: c.day, kind: c.kind, live: c.live, bad: c.problem, due: c.tile.tone !== null }] : [])),
  )
  const at = cells.find((c) => c.live) ?? (day ? cells.find((c) => c.bad) : undefined) ?? cells.find((c) => c.due) ?? cells[0]
  return at ? { storeId: at.storeId, day: at.day, kind: at.kind } : null
}

/** The list and count a check shows, with an extra task just sent already on it. */
export function taskSections(cell: CellView, chat: OwnerCheckChat): TaskSection[] {
  const base = cell.plan ?? cell.tasks
  if (!cell.plan) return base
  const known = new Set(base.flatMap((s) => s.items.map((i) => i.itemId)))
  const gone = new Set(chat.messages.filter((m) => m.extra).map((m) => m.id))
  const name = extraSectionName(cell.kind).en
  const fresh: TaskLine[] = chat.messages
    .filter((m) => m.extra && m.day === cell.day && !known.has(m.id))
    .map((m) => ({ itemId: m.id, item: messageText(m, "en").text, done: false, by: null, at: null, late: false, note: null, photo: false, photoId: null }))
  const has = base.some((s) => s.section === name)
  return [...(fresh.length > 0 && !has ? [{ section: name, items: [] }] : []), ...base]
    .map((s) => (s.section === name ? { ...s, items: [...s.items.filter((i) => i.done || !i.itemId || gone.has(i.itemId)), ...fresh] } : s))
    .filter((s) => s.items.length > 0)
}

export function countOf(cell: CellView, sections: TaskSection[]): { done: number; total: number } {
  if (!cell.plan) return { done: cell.done, total: cell.total }
  const all = sections.flatMap((s) => s.items)
  return { done: all.filter((i) => i.done).length, total: all.length }
}

/** How a check went, in a few words, for its row and its head. */
export function checkWords(cell: CellView, n: { done: number; total: number }): { text: string; bad: boolean } {
  if (cell.live) return { text: `${cell.overdue ? "Overdue, " : ""}${n.done} of ${n.total} done`, bad: cell.overdue }
  if (cell.tile.tone === "miss") {
    return { text: cell.missed.length > 0 && cell.missed.length < cell.total ? `${cell.missed.length} of ${cell.total} missed` : "Missed, nobody sent it", bad: true }
  }
  if (cell.tile.tone === "ok") {
    if (cell.autoClosed || !cell.submittedAt) return { text: `All ${cell.total} done`, bad: false }
    return { text: `Sent ${cell.submittedAt}${cell.problem ? ", late," : ""}${cell.by ? ` by ${cell.by}` : ""}`, bad: false }
  }
  return { text: cell.label, bad: false }
}

/** The smaller line under the check's name in its head. */
export function headWords(cell: CellView, n: { done: number; total: number }): string {
  if (!cell.live) {
    if (cell.tile.tone === "miss" && cell.meta) return cell.meta
    const said = checkWords(cell, n).text
    // Paused: how the practice is going.
    return cell.tile.tone === null && cell.meta ? `${said} · ${cell.meta}` : said
  }
  const on = cell.people
  const who = on.length === 0 ? "Nobody has started" : `${on.length > 2 ? `${on[0]} and ${on.length - 1} others` : on.join(" and ")} ${on.length === 1 ? "is" : "are"} on it`
  return `${who} · closes ${cell.dueLabel}`
}

const LA = "America/Los_Angeles"
/** "5:41 pm" in LA. */
export const clock = (at: number) => new Date(at).toLocaleTimeString("en-US", { timeZone: LA, hour: "numeric", minute: "2-digit" }).toLowerCase()
export const dayIn = (at: number) => new Date(at).toLocaleDateString("en-CA", { timeZone: LA })

/** "Today", "Yesterday", "Sunday", then "Dec 12". */
export function dayWord(day: string, today: string): string {
  const back = Math.round((Date.parse(today) - Date.parse(day)) / 86_400_000)
  if (back <= 0) return "Today"
  if (back === 1) return "Yesterday"
  return new Date(`${day}T12:00:00Z`).toLocaleDateString("en-US", back < 7 ? { timeZone: "UTC", weekday: "long" } : { timeZone: "UTC", month: "short", day: "numeric" })
}

/** A message in one line, for the list. */
export function lastLine(m: CheckChatMessage): string {
  const text = messageText(m, "en").text || (m.photo || m.photoGone ? "Photo" : "")
  return `${m.mine ? "You" : m.by.replace(/\.$/, "")}: ${text}`
}

/** Plays a small move on `el` with the shared rise time, which reduced motion sets to 0. */
export function slideIn(el: HTMLElement | null, x: number, y: number) {
  if (!el || typeof el.animate !== "function") return
  const css = getComputedStyle(el)
  const ms = parseFloat(css.getPropertyValue("--ct-dur-rise"))
  if (!ms) return
  el.animate([{ opacity: 0, transform: `translate(${x}px, ${y}px)` }, { opacity: 1, transform: "none" }], {
    duration: ms,
    easing: css.getPropertyValue("--ct-ease").trim() || "ease-out",
  })
}
