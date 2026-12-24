import { CHECK_LABEL, clockLabel, dayLabel, type CheckKindName } from "@/lib/checks/time"
import type { CellStatus } from "@/lib/checks/status"
import { platformLabel } from "@/lib/counter/channels"
import { pct, plural } from "@/lib/counter/format"
import { checkDayHref, checkTaskHref, harriPersonHref, invoiceHref, reviewsHref } from "@/lib/counter/links"
import { shiftFlags, type PersonPunch } from "@/lib/counter/person-plain"
import { invoiceStanding } from "@/lib/counter/page-words"
import { reasonLabel } from "@/lib/counter/invoice-reasons"

/** The words on one store's day. Pure: `adapters/store-day.ts` reads, this says. */

export type NeedRow = { key: string; lead: string; title: string; sub: string; href: string }

/** More than this many missed on one check is one row that opens the check, not a row each. */
const MISSED_EACH = 3
/** A review's words, cut for a row; the page it opens has them all. */
const QUOTE = 90

type DayReview = { id: string; storeId: string; rating: number; text: string | null; platform: string; at: Date }

export function reviewNeeds(reviews: readonly DayReview[]): NeedRow[] {
  return reviews.map((r) => ({
    key: `review:${r.id}`,
    lead: `${r.rating}★`,
    title: r.text ? `“${r.text.length > QUOTE ? `${r.text.slice(0, QUOTE).trimEnd()}…` : r.text}”` : "A low review with no words",
    sub: `${platformLabel(r.platform)} review, came in at ${clockLabel(r.at)}`,
    href: reviewsHref({ storeId: r.storeId, review: r.id }),
  }))
}

/** One row a person: Harri can flag the same punch many times. */
export function punchNeeds(punches: ReadonlyArray<PersonPunch & { userId: number }>, nameOf: ReadonlyMap<number, string>): NeedRow[] {
  const by = new Map<number, PersonPunch[]>()
  for (const p of punches) by.set(p.userId, [...(by.get(p.userId) ?? []), p])
  const rows: NeedRow[] = []
  for (const [userId, mine] of by) {
    const { noClockOut, words } = shiftFlags(mine)
    // A late clock-in is worth knowing, but there is nothing left to fix.
    if (!words.some((w) => w.startsWith("no clock"))) continue
    rows.push({
      key: `punch:${userId}`,
      lead: "Punch",
      title: `${nameOf.get(userId) ?? "Someone not on the roster"} has no clock-${noClockOut ? "out" : "in"}`,
      sub: "Flagged by Harri. The hours aren’t final until it is fixed there",
      href: harriPersonHref(userId),
    })
  }
  return rows
}

export type DayCheck = {
  storeId: string
  kind: CheckKindName
  day: string
  status: CellStatus
  done: number
  total: number
  sent: boolean
  missed: Array<{ item: string; itemId: string | null }>
}

const checkName = (c: DayCheck) => `${CHECK_LABEL[c.kind].en} check`

export function checkNeeds(checks: readonly DayCheck[]): NeedRow[] {
  return checks.flatMap((c): NeedRow[] => {
    // Nothing is owed on a day marked closed, though its auto-closed record stays.
    if (c.status === "closed") return []
    const name = checkName(c)
    const open = { key: `check:${c.kind}`, lead: "Missed", href: checkDayHref(c) }
    if (c.status === "missed" && !c.sent) return [{ ...open, title: `Nobody did the ${name.toLowerCase()}`, sub: `${c.total} tasks on the list` }]
    if (c.missed.length === 0) return []
    if (c.missed.length > MISSED_EACH) return [{ ...open, title: `${c.missed.length} tasks on the ${name.toLowerCase()}`, sub: `${c.done} of ${c.total} were ticked` }]
    return c.missed.map((t) => ({
      key: `check:${c.kind}:${t.itemId ?? t.item}`,
      lead: "Missed",
      title: t.item,
      sub: name,
      href: checkTaskHref({ storeId: c.storeId, kind: c.kind, item: t.itemId ?? t.item, day: c.day }),
    }))
  })
}

/** "Morning done, night missed 1 task" */
export function checksWords(checks: readonly DayCheck[]): { done: number; of: number; words: string } | null {
  const counted = checks.filter((c) => !["off", "closed", "before", "paused"].includes(c.status))
  if (counted.length === 0) return null
  const clean = (c: DayCheck) => c.sent && c.missed.length === 0
  const words = counted.map((c) => {
    const kind = CHECK_LABEL[c.kind].en
    if (clean(c)) return `${kind} done${c.status === "late" ? " late" : ""}`
    if (c.sent) return `${kind} missed ${plural(c.missed.length, "task")}`
    if (c.status === "missed") return `${kind} not done`
    return `${kind} not in yet`
  })
  return { done: counted.filter(clean).length, of: counted.length, words: words.map((w, i) => (i === 0 ? w : w.charAt(0).toLowerCase() + w.slice(1))).join(", ") }
}

type DayInvoice = { id: string; vendor: string; number: string; total: number; day: string; review: boolean; reasons: string[] }

export function invoiceNeeds(invoices: readonly DayInvoice[]): NeedRow[] {
  return invoices
    .filter((i) => i.review)
    .map((i) => ({
      key: `invoice:${i.id}`,
      lead: "Invoice",
      title: `${i.vendor}, ${dayLabel(i.day)}`,
      sub: i.reasons.length > 0 ? `${reasonLabel(i.reasons[0])}` : invoiceStanding({ status: "REVIEW" }).word,
      href: invoiceHref(i.id),
    }))
}

/** "Hollywood sold $3,664 and kept at most $1,020." */
export function daySentence(a: {
  store: string
  sales: string | null
  kept: string | null
  lost: boolean
  atMost: boolean
  /** Not finished: the day is still running, or it is over and its last sales are not in yet. */
  open: "today" | "syncing" | null
}): string {
  if (a.sales === null) return a.open ? `${a.store} has no sales yet${a.open === "today" ? " today" : ""}.` : `${a.store} has no sales on file for this day.`
  if (a.open) return `${a.store} sold ${a.sales} so far${a.open === "today" ? " today" : ", with the last sales still coming in"}.`
  if (a.kept === null) return `${a.store} sold ${a.sales}.`
  if (a.lost) return `${a.store} sold ${a.sales} and lost ${a.atMost ? "at least " : ""}${a.kept}.`
  return `${a.store} sold ${a.sales} and kept ${a.atMost ? "at most " : ""}${a.kept}.`
}

export function salesChange(now: number, before: number): { change: string; tone: "up" | "down" | "flat" } | null {
  if (before <= 0) return null
  const d = (now - before) / before
  if (Math.abs(d) < 0.0005) return { change: "Same", tone: "flat" }
  return { change: `${d > 0 ? "▲" : "▼"} ${pct(Math.abs(d))}`, tone: d > 0 ? "up" : "down" }
}
