import type { PnlPlain, PlainWeek } from "@/lib/counter/pnl-plain"
import { money, pct, plural } from "@/lib/counter/format"
import { alertGroupWords, countByTarget } from "@/lib/counter/alert-groups"
import { isSupplyAlert, SUPPLIES_HREF, supplyCountSay } from "@/lib/checks/supply-words"
import { timeRecordsGroup, type TimeRecordsNeed } from "@/lib/counter/time-records"

/**
 * The Overview "made plain" (owner's go, 2026-11-18; mock
 * https://claude.ai/artifact/8ZrnRsGAYWc2WV6tg6wb5D): one sentence that says
 * how the period went, the sales figure with the period before, the kept
 * figure, status in words, one card per store and Needs you in a few groups.
 *
 * It computes no money of its own. Sales, kept, "at most", the eight weeks
 * and every store's sales and labor come from the P&L's own reading
 * (`buildPlain` in `pnl-plain.ts`), so the Overview and the P&L can never
 * print two different numbers for one week. Orders come from the Overview's
 * store cards (the channel mix), and the alert groups from the alert inbox.
 */

export type OverviewTone = "good" | "warn" | "bad"

export interface OverviewStatus {
  tone: OverviewTone
  text: string
}

export interface OverviewStore {
  storeId: string
  name: string
  sales: number
  /** Sales change against the period before, in dollars; null with no earlier sales. */
  salesChange: number | null
  /**
   * The same change as a fraction; null with no earlier sales, or when the
   * earlier sales are under `MIN_PRIOR_FOR_PCT` and a percent would read as
   * a boom (a pre-open week's $40 against this week's $9,000).
   */
  salesChangePct: number | null
  /** Null when the orders did not load: unknown, never 0. */
  orders: number | null
  /** Labor as a share of sales; null when any labor is missing, so it is never read low. */
  laborPct: number | null
  laborMissingDays: number
  /** What the store kept, its share of sales, and whether that is an upper bound: the P&L's own reading, passed through. */
  kept: number
  keptPct: number | null
  keptAtMost: boolean
  /** Food and delivery-app fees as a share of each sales dollar; null where the P&L has none. */
  foodShare: number | null
  feesShare: number | null
}

export interface OverviewNeed {
  key: string
  tone: Exclude<OverviewTone, "good">
  what: string
  why: string | null
  action: { label: string; href: string }
}

export interface OverviewPlain {
  sentence: string
  sales: number
  /** Against the period before; null when there is none to compare. */
  salesVs: {
    amount: number
    pct: number | null
    label: string
    /** Set while the last day is incomplete: "so far today (through 11 am), vs the same time last Wednesday". */
    against?: string
  } | null
  /**
   * While the range's last day is still trading or syncing, what is being
   * compared (or that the comparison waits). Null for a completed range.
   */
  compareNote: string | null
  kept: number
  keptPct: number | null
  /** "at most · 2 Glendale days of labor missing", or null when nothing is missing. */
  keptAtMost: string | null
  /** The completeness line beside the figure: `keptAtMost` plus what is estimated. See `PnlPlain.keptNote`. */
  keptNote: string | null
  weeks: PlainWeek[]
  statuses: OverviewStatus[]
  stores: OverviewStore[]
  needs: OverviewNeed[]
}

/** An open alert, as much of it as the grouping reads. */
export interface OverviewAlert {
  target: string
  storeId: string
  source?: string
  title?: string
}

export interface OverviewPlainInput {
  pnl: PnlPlain
  /** The single store's name when the page is scoped to one. */
  storeName: string | null
  /** Orders per store id, or null when they did not load. */
  orders: Record<string, number> | null
  /** Open alerts as loaded (the inbox returns the newest 100), and how many are open in all. Null when the inbox did not load. */
  alerts: { rows: OverviewAlert[]; open: number } | null
  /**
   * Missed clock-ins and clock-outs Harri flagged this week (`loadTimeRecordsNeed`).
   * Read straight off Harri's alerts, never written as `Alert` rows. Null when
   * there are none or the read failed.
   */
  timeRecords?: TimeRecordsNeed | null
  /** Menu boards that are dark, or whose picture is older than a price change (the Screens page's own warnings). */
  screens?: ReadonlyArray<{ key: string; kind: "prices" | "off"; what: string; why: string }>
}

/** Things crew need that Overview names before "and N more". */
const SUPPLIES_NAMED = 3

const WORDS = ["no", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"]
const inWords = (n: number) => WORDS[n] ?? String(n)


/** Below this much earlier sales a change is said in dollars only, never as a percent. */
const MIN_PRIOR_FOR_PCT = 500

/** A change as a fraction of the earlier figure, or null when the earlier figure is too small to divide by. */
const changePct = (change: number, prior: number) => (prior >= MIN_PRIOR_FOR_PCT ? change / prior : null)

export function buildOverviewPlain(input: OverviewPlainInput): OverviewPlain {
  const { pnl: p } = input
  const v = p.vsPrior
  // The base is the prior figure the change was measured against, which for
  // an incomplete day is the prior's same hours, not today's sales less the change.
  const salesVs = v
    ? {
        amount: v.sales,
        pct: changePct(v.sales, v.salesPrior),
        label: v.label,
        ...(v.against ? { against: v.against } : {}),
      }
    : null

  /* ── one card per store, from the P&L's own store reading ── */
  const stores: OverviewStore[] = p.stores.map((s) => ({
    storeId: s.storeId,
    name: s.name,
    sales: s.sales,
    salesChange: s.salesChange,
    salesChangePct:
      s.salesChange === null ? null : changePct(s.salesChange, s.salesPrior ?? s.sales - s.salesChange),
    // A store the mix has no reading for is unknown, not zero orders.
    orders: input.orders && Object.hasOwn(input.orders, s.storeId) ? input.orders[s.storeId] : null,
    laborPct: s.laborMissingDays > 0 ? null : s.labor,
    laborMissingDays: s.laborMissingDays,
    kept: s.kept,
    keptPct: s.keptPct,
    keptAtMost: s.atMost,
    foodShare: s.food,
    feesShare: s.fees,
  }))

  /* ── the sentence ── */
  const parts: string[] = []
  // An incomplete last day says first what is being compared, or that the
  // comparison waits, so no figure below reads as a whole day against a part.
  if (p.compareNote && p.sales > 0) parts.push(p.compareNote)
  if (p.sales <= 0) {
    parts.push("No sales came in for this period yet.")
  } else {
    // Counted from the stores that sold, which are the cards under it.
    const selling = stores.filter((s) => s.sales > 0).length
    const who =
      input.storeName ??
      (selling === 1 ? "Your store" : selling > 1 ? `Your ${inWords(selling)} stores` : "Your stores")
    const change = salesVs
      ? `, ${salesVs.amount >= 0 ? "up" : "down"} ${money(Math.abs(salesVs.amount))}${
          salesVs.pct === null ? "" : ` (${pct(Math.abs(salesVs.pct))})`
        } on ${salesVs.label},`
      : ""
    const kept =
      p.kept >= 0
        ? `kept ${p.atMost ? "at most " : p.keptNote ? "an estimated " : ""}${money(p.kept)}`
        : `lost ${money(Math.abs(p.kept))}`
    parts.push(`${who} sold ${money(p.sales)}${change} and ${kept} after app fees, food, labor and rent.`)

    const compared = stores.filter((s) => s.salesChange !== null)
    const slipped = compared.filter((s) => (s.salesChange ?? 0) < 0)
    const grew = compared.filter((s) => (s.salesChange ?? 0) > 0)
    if (compared.length > 1 && salesVs) {
      if (slipped.length === 1) parts.push(`${slipped[0].name} was the one store that sold less.`)
      else if (slipped.length === 0) parts.push(grew.length === compared.length ? "Every store sold more." : "No store sold less.")
      else if (slipped.length < compared.length) parts.push(`${listNames(slipped.map((s) => s.name))} sold less.`)
      else parts.push("Every store sold less.")
    }
    if (p.atMost) {
      parts.push(
        p.gaps.laborMissingDays > 0
          ? "Some labor is missing, so you really kept less."
          : "Some costs are not on file, so you really kept less.",
      )
    } else if (p.keptNote) parts.push("Part of that is estimated.")
  }

  /* ── status in words ── */
  const statuses: OverviewStatus[] = []
  if (salesVs && p.sales > 0) {
    statuses.push(
      salesVs.amount >= 0
        ? { tone: "good", text: `Sales up on ${salesVs.label}` }
        : { tone: "bad", text: `Sales down on ${salesVs.label}` },
    )
  }
  for (const s of stores) {
    if (s.laborMissingDays > 0) statuses.push({ tone: "warn", text: `${s.name} labor missing ${plural(s.laborMissingDays, "day")}` })
  }
  if (stores.length === 0 && p.atMost) statuses.push({ tone: "warn", text: "Some labor missing" })
  for (const st of p.statuses) {
    // Missing labor is said per store above; the P&L's other cost inputs
    // (estimated labor among them) carry over as they are.
    if (st.tone !== "ok" && !(st.tone === "bad" && st.text.startsWith("Labor"))) {
      statuses.push({ tone: st.tone === "bad" ? "bad" : "warn", text: st.text })
    }
  }
  if (statuses.every((s) => s.tone === "good") && p.sales > 0 && p.keptNote === null) {
    statuses.push({ tone: "good", text: "Every cost on file" })
  }

  /* ── Needs you, a few groups ── */
  const needs: OverviewNeed[] = p.todos.map((t, i) => ({
    key: `pnl-${i}`,
    tone: t.tone,
    what: t.title,
    why: t.items.join(" "),
    action: t.action,
  }))
  // Time records first among the alert groups: until a missed punch is fixed
  // in Harri, labor (and so every cost figure above) reads wrong.
  if (input.timeRecords) {
    const g = timeRecordsGroup(input.timeRecords)
    needs.push({ key: "time-records", tone: "warn", what: g.what, why: g.why, action: g.action })
  }
  // Customers are looking at these now. One line each kind, so a store with many TVs is not a list.
  for (const kind of ["off", "prices"] as const) {
    const of = (input.screens ?? []).filter((w) => w.kind === kind)
    if (of.length === 0) continue
    needs.push({
      key: `screens-${kind}`,
      tone: "warn",
      what: of.length === 1 ? of[0].what : kind === "off" ? `${of.length} TVs are off while the store is open` : `${of.length} menu pictures are older than a price change`,
      why: of.length === 1 ? of[0].why : `${of.slice(0, 2).map((w) => w.what).join(". ")}.${of.length > 2 ? ` And ${of.length - 2} more.` : ""}`,
      action: { label: "Open Screens", href: "/dashboard/screens" },
    })
  }
  if (input.alerts === null) {
    // Never an empty Needs you that reads as all clear.
    needs.push({
      key: "alerts-unread",
      tone: "warn",
      what: "Alerts did not load",
      why: "Open the alerts page to see what is waiting.",
      action: { label: "Open alerts", href: "/dashboard/alerts" },
    })
  } else if (input.alerts.rows.length > 0) {
    // What crew are out of is named, first: someone has to buy it today.
    const supplies = input.alerts.rows.filter(isSupplyAlert)
    if (supplies.length > 0) {
      const names = supplies.flatMap((a) => (a.title ? [a.title] : []))
      const more = names.length - SUPPLIES_NAMED
      needs.unshift({
        key: "crew-supplies",
        tone: "warn",
        what: supplyCountSay(supplies.length),
        why: `${names.slice(0, SUPPLIES_NAMED).join(". ")}.${more > 0 ? ` And ${more} more.` : ""}`,
        action: { label: "See what's needed", href: SUPPLIES_HREF },
      })
    }
    const groups = countByTarget(input.alerts.rows.filter((a) => !isSupplyAlert(a)))
    const partial = input.alerts.open > input.alerts.rows.length
    groups.forEach(([target, n]) => {
      const g = alertGroupWords(target)
      needs.push({
        key: `alerts-${target}`,
        tone: "warn",
        what: `${n} ${n === 1 ? g.one : g.many}`,
        // The inbox loads the most serious first, so a partial page is said on every group.
        why: partial
          ? `Counted from the ${input.alerts!.rows.length} most serious of ${input.alerts!.open} open alerts.`
          : null,
        action: { label: g.label, href: "/dashboard/alerts" },
      })
    })
  }

  return {
    sentence: parts.join(" "),
    sales: p.sales,
    salesVs,
    compareNote: p.compareNote,
    kept: p.kept,
    keptPct: p.keptPct,
    keptAtMost: p.atMost,
    keptNote: p.keptNote,
    weeks: p.weeks,
    statuses,
    stores,
    needs,
  }
}

function listNames(names: string[]): string {
  if (names.length <= 1) return names.join("")
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`
}
