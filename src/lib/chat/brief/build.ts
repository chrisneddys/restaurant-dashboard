import { shortStoreName } from "@/lib/checks/names"
import { plainName } from "@/lib/counter/plain-names"
import { prisma } from "@/lib/prisma"
import { getAccountStores } from "@/lib/account-stores"
import { businessDay } from "@/lib/counter/business-date"
import { loadElapsedCompare } from "@/lib/counter/adapters/elapsed-compare"
import { loadPrices } from "@/lib/counter/adapters/prices"
import { money, pct, unitCost } from "@/lib/counter/format"
import { barsOf, lineOf, tableOf, type Presentation } from "@/lib/chat/present"
import { loadNewestInvoices } from "@/lib/chat/tools/invoices"
import { getPnlWindows, type PnlTotals, type PnlWindowSpec, type PnlWindowsResult } from "@/lib/chat/tools/pnl"
import { getTopMenuItems } from "@/lib/chat/tools/menu"
import { loadInventoryStatus } from "@/lib/chat/tools/inventory"
import { getCleaningChecks } from "@/lib/chat/tools/checks"
import { getCrewAndSchedule } from "@/lib/chat/tools/crew"
import { getWeatherAndEvents } from "@/lib/chat/tools/weather-events"
import type { ChatToolContext } from "@/lib/chat/tools/types"
import type {
  BriefCard,
  BriefFacts,
  BriefPictureId,
  BriefWindow,
  BusinessBrief,
} from "./types"

/**
 * BUILDING THE BRIEF.
 *
 * ## Where each number comes from (nothing here is a new formula)
 *
 * - Sales, kept, labor %, food cost % — ONE `getPnlWindows` load (the chat
 *   P&L tool's, `computeStorePnL` underneath, the function the P&L pages
 *   use) over this week plus the eight Monday weeks before it. Each window
 *   (yesterday, a week, Mon to yesterday) is computed from those rows as ONE
 *   period, so the period rules — a closed day in a week carries its share
 *   of fixed labor — are the P&L page's, not a sum of daily statements. One
 *   load, sliced (docs/query-rules.md rule 1), instead of a rollup per window.
 * - Sales so far today against the same time on the comparison day —
 *   `loadElapsedCompare`, the Overview's own like-for-like read.
 * - Top sellers — `getTopMenuItems`; price movers — `loadPrices` (the Prices
 *   page's movers and spike guard); invoices in review — the count the
 *   Invoices page and the Ask morning brief read; inventory, store checks,
 *   crew and weather — their chat tools.
 *
 * ## Tenancy
 *
 * Every load is scoped by `ctx.accountId`: the tools through
 * `resolveStoreIds`, `loadPrices` and `loadElapsedCompare` by their
 * `accountId`, invoices by their own `accountId` column.
 *
 * ## Failure
 *
 * Every section is independent and bounded by a timeout. A section that fails
 * is named in `unavailable` and in the text, so the fast lane escalates a
 * question about it to the tool loop instead of answering without it.
 */

const BRIEF_VERSION = 5
/** Newest invoices the brief lists for each store. */
const STORE_INVOICES = 4
/** Items to order now the brief names for each store. */
const BRIEF_ORDER_ITEMS = 6
/** Per-section ceiling. The brief is built ahead of the question whenever it can be (see `cache.ts`). */
const SECTION_TIMEOUT_MS = 8_000
const WEEKS = 8

const DAY_MS = 86_400_000
const WEEKDAY = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"]
const MONTH = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]

/** `YYYY-MM-DD` ± n days, on the UTC-midnight encoding `@db.Date` uses. */
export function addDaysIso(iso: string, n: number): string {
  return new Date(new Date(`${iso}T00:00:00.000Z`).getTime() + n * DAY_MS).toISOString().slice(0, 10)
}

function weekdayOf(iso: string): number {
  return new Date(`${iso}T00:00:00.000Z`).getUTCDay()
}

/** "Tue Dec 16" */
export function dayWords(iso: string): string {
  const d = new Date(`${iso}T00:00:00.000Z`)
  return `${WEEKDAY[d.getUTCDay()].slice(0, 3)} ${MONTH[d.getUTCMonth()]} ${d.getUTCDate()}`
}

/** "Dec 8" */
function shortDay(iso: string): string {
  const d = new Date(`${iso}T00:00:00.000Z`)
  return `${MONTH[d.getUTCMonth()]} ${d.getUTCDate()}`
}

/** The calendar windows the brief reports, all derived from today's LA business day. */
export function briefCalendar(today: string) {
  const offset = (weekdayOf(today) + 6) % 7 // days since Monday
  const weekStart = addDaysIso(today, -offset)
  const yesterday = addDaysIso(today, -1)
  const weeks = Array.from({ length: WEEKS }, (_, i) => {
    const start = addDaysIso(weekStart, -7 * (WEEKS - i))
    return { start, end: addDaysIso(start, 6) }
  })
  return {
    today,
    yesterday,
    sameDayLastWeek: addDaysIso(yesterday, -7),
    weekStart,
    /** Monday..yesterday; null on a Monday, when no day of this week is finished. */
    weekToDate: offset >= 1 ? { start: weekStart, end: yesterday } : null,
    sameDaysLastWeek: offset >= 1 ? { start: addDaysIso(weekStart, -7), end: addDaysIso(yesterday, -7) } : null,
    lastWeek: weeks[WEEKS - 1],
    weekBefore: weeks[WEEKS - 2],
    weeks,
    loadFrom: weeks[0].start,
  }
}

type Calendar = ReturnType<typeof briefCalendar>

async function section<T>(
  name: string,
  unavailable: string[],
  load: () => Promise<T>,
): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      load(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${name} timed out`)), SECTION_TIMEOUT_MS)
      }),
    ])
  } catch {
    unavailable.push(name)
    return null
  } finally {
    if (timer) clearTimeout(timer)
  }
}

/** The words for Monday..yesterday: "Monday" on a Tuesday, else "Mon to yesterday". */
export function weekToDateWords(cal: Pick<Calendar, "weekToDate">): string {
  if (!cal.weekToDate) return "this week"
  return cal.weekToDate.start === cal.weekToDate.end ? "Monday" : "Mon to yesterday"
}

/** The brief's windows, as the P&L load computes them: all-stores keys, then `week:<start>`. */
function windowSpecs(cal: Calendar): PnlWindowSpec[] {
  const specs: PnlWindowSpec[] = [
    { key: "yesterday", from: cal.yesterday, to: cal.yesterday },
    { key: "sameDayLastWeek", from: cal.sameDayLastWeek, to: cal.sameDayLastWeek },
    { key: "lastWeek", from: cal.lastWeek.start, to: cal.lastWeek.end },
    { key: "weekBefore", from: cal.weekBefore.start, to: cal.weekBefore.end },
  ]
  if (cal.weekToDate && cal.sameDaysLastWeek) {
    specs.push(
      { key: "weekToDate", from: cal.weekToDate.start, to: cal.weekToDate.end },
      { key: "sameDaysLastWeek", from: cal.sameDaysLastWeek.start, to: cal.sameDaysLastWeek.end },
    )
  }
  for (const w of cal.weeks) specs.push({ key: `week:${w.start}`, from: w.start, to: w.end })
  return specs
}

function briefWindow(label: string, from: string, to: string, t: PnlTotals): BriefWindow {
  return {
    label,
    from,
    to,
    netSales: t.grossSales,
    kept: t.bottomLine,
    laborDollars: t.laborDollars,
    laborPct: t.laborPct,
    foodCostDollars: t.cogsDollars,
    foodCostPct: t.cogsPct,
  }
}

/** Every named window the brief reports, for all stores (`storeId` null) or one store. */
function windowsFor(pnl: PnlWindowsResult, cal: Calendar, storeId: string | null) {
  const windows: Record<string, BriefWindow> = {}
  const totalsOf = (key: string): PnlTotals | null => {
    const w = pnl.windows[key]
    if (!w) return null
    if (storeId === null) return w.totals
    return w.perStore.find((s) => s.storeId === storeId)?.totals ?? null
  }
  const put = (key: string, label: string, from: string, to: string) => {
    const t = totalsOf(key)
    if (t) windows[key] = briefWindow(label, from, to, t)
  }
  put("yesterday", `Yesterday (${dayWords(cal.yesterday)})`, cal.yesterday, cal.yesterday)
  put("sameDayLastWeek", `Same day last week (${dayWords(cal.sameDayLastWeek)})`, cal.sameDayLastWeek, cal.sameDayLastWeek)
  if (cal.weekToDate && cal.sameDaysLastWeek) {
    // "Mon to yesterday" in the label itself: the Overview's week-to-date
    // includes today, and this one does not, so it must not read as that number.
    put(
      "weekToDate",
      `This week so far, ${weekToDateWords(cal)} (${dayWords(cal.weekToDate.start)} – ${dayWords(cal.weekToDate.end)})`,
      cal.weekToDate.start,
      cal.weekToDate.end,
    )
    put(
      "sameDaysLastWeek",
      `Same days last week (${dayWords(cal.sameDaysLastWeek.start)} – ${dayWords(cal.sameDaysLastWeek.end)})`,
      cal.sameDaysLastWeek.start,
      cal.sameDaysLastWeek.end,
    )
  }
  put("lastWeek", `Last week (${dayWords(cal.lastWeek.start)} – ${dayWords(cal.lastWeek.end)})`, cal.lastWeek.start, cal.lastWeek.end)
  put("weekBefore", `Week before (${dayWords(cal.weekBefore.start)} – ${dayWords(cal.weekBefore.end)})`, cal.weekBefore.start, cal.weekBefore.end)
  return windows
}

/** Change as a fraction, or null with nothing to compare against. */
function change(now: number | null | undefined, then: number | null | undefined): number | null {
  if (now == null || then == null || then === 0) return null
  return now / then - 1
}

function signedPct(f: number | null): string {
  if (f === null) return "n/a"
  return `${f >= 0 ? "+" : "−"}${(Math.abs(f) * 100).toFixed(1)}%`
}

function windowLine(w: BriefWindow, opts: { costs: boolean }): string {
  const base = `${w.label}: net sales ${money(w.netSales)}`
  if (!opts.costs) return base
  return `${base}; kept ${money(w.kept)}; labor ${money(w.laborDollars)} (${pct(w.laborPct)}); food cost ${money(w.foodCostDollars)} (${pct(w.foodCostPct)})`
}

function signedMoney(v: number): string {
  return `${v >= 0 ? "+" : "−"}${money(Math.abs(v))}`
}

function signedPts(fractionDiff: number): string {
  const pts = Math.round(fractionDiff * 1000) / 10
  return pts === 0 ? "0.0 pts" : `${pts > 0 ? "+" : "−"}${Math.abs(pts).toFixed(1)} pts`
}

function pairLine(label: string, now: BriefWindow | undefined, then: BriefWindow | undefined): string | null {
  if (!now || !then) return null
  return `${label}: net sales ${signedPct(change(now.netSales, then.netSales))} (${signedMoney(now.netSales - then.netSales)}), kept ${signedMoney(now.kept - then.kept)}, labor ${signedPts(now.laborPct - then.laborPct)}, food cost ${signedPts(now.foodCostPct - then.foodCostPct)}`
}

/** "so far today (through noon), vs the same time last Wednesday" → "the same time last Wednesday". */
function comparisonWords(against: string | null): string {
  if (!against) return "the same time on the comparison day"
  return against.replace(/^so far today[^,]*,\s*/i, "").replace(/^vs\.?\s+/i, "")
}

function hourWords(h: number): string {
  const x = ((h % 24) + 24) % 24
  if (x === 0) return "midnight"
  if (x === 12) return "noon"
  return x < 12 ? `${x} am` : `${x - 12} pm`
}

export interface BuildBriefInput {
  ctx: ChatToolContext
  now?: Date
  stamp: string
  asOf: string | null
}

export async function buildBusinessBrief(input: BuildBriefInput): Promise<BusinessBrief> {
  const startedAt = performance.now()
  const { ctx } = input
  const now = input.now ?? new Date()
  const today = businessDay(now)
  const cal = briefCalendar(today)
  const unavailable: string[] = []
  const accountId = ctx.accountId

  const stores = await getAccountStores(accountId)
  const storeIds = stores.map((s) => s.id)
  const todayLocal = (() => {
    const [y, m, d] = today.split("-").map(Number)
    return new Date(y, m - 1, d)
  })()

  // Independent loads, together (query rule 4).
  const [pnl, elapsed, top, prices, invoices, inventory, checks, crew, weather] = await Promise.all([
    section("sales and P&L", unavailable, () =>
      getPnlWindows(ctx, { from: cal.loadFrom, to: cal.today, windows: windowSpecs(cal) }),
    ),
    section("sales so far today", unavailable, () =>
      loadElapsedCompare({ range: { start: todayLocal, end: todayLocal }, storeId: null, accountId, now }),
    ),
    section("top sellers", unavailable, () =>
      getTopMenuItems.execute(
        { dateRange: { from: addDaysIso(cal.yesterday, -6), to: cal.yesterday }, sortBy: "revenue", topN: 8 } as never,
        ctx,
      ),
    ),
    section("price movers", unavailable, () => loadPrices(accountId)),
    section("invoices", unavailable, async () => {
      const where = { accountId, status: "REVIEW" as const }
      const [n, sample, newest] = await Promise.all([
        prisma.invoice.count({ where }),
        prisma.invoice.findMany({
          where,
          orderBy: { invoiceDate: "desc" },
          take: 3,
          select: { id: true, vendorName: true, invoiceNumber: true, totalAmount: true },
        }),
        // One small indexed read per store: "the latest at Glendale" needs
        // Glendale's newest, however busy the other stores were. The chat's
        // own `listInvoices` read, so the two lanes name the same invoice.
        Promise.all(
          stores.map(async (s) => ({
            storeId: s.id,
            storeName: shortStoreName(s.name),
            invoices: (
              await loadNewestInvoices(prisma, accountId, { storeIds: [s.id], limit: STORE_INVOICES, withItems: true, now })
            ).invoices,
          })),
        ),
      ])
      return { n, sample, newest }
    }),
    // The Inventory page's own lines, by account and not by session: a brief
    // rebuilt after a sync has no signed-in owner, and must say the same.
    section("inventory", unavailable, () => loadInventoryStatus(accountId, stores, { only: "order_now", limit: BRIEF_ORDER_ITEMS })),
    section("store checks", unavailable, () =>
      getCleaningChecks.execute({ dateRange: { from: cal.yesterday, to: cal.today } } as never, ctx),
    ),
    section("crew schedule", unavailable, () =>
      getCrewAndSchedule.execute({ dateRange: { from: cal.today, to: addDaysIso(cal.today, 1) } } as never, ctx),
    ),
    section("weather", unavailable, () =>
      getWeatherAndEvents.execute({ dateRange: { from: cal.today, to: addDaysIso(cal.today, 2) } } as never, ctx),
    ),
  ])

  /* ── P&L windows ───────────────────────────────────────────────────── */
  const dayIndex = new Map<string, number>()
  pnl?.daily.periods.forEach((p, i) => dayIndex.set(p.startDate, i))
  const windows = pnl ? windowsFor(pnl, cal, null) : {}
  const weeks: BriefWindow[] = pnl
    ? cal.weeks
        .map((w) => {
          const t = pnl.windows[`week:${w.start}`]
          return t ? briefWindow(`Week of ${shortDay(w.start)}`, w.start, w.end, t.totals) : null
        })
        .filter((w): w is BriefWindow => w !== null)
    : []
  const salesRow = pnl?.daily.rows.find((r) => r.code === "TOTAL_SALES")
  const days =
    pnl && salesRow
      ? pnl.daily.periods
          .map((p, i) => ({ date: p.startDate, netSales: salesRow.values[i] ?? 0 }))
          .filter((d) => d.date < cal.today)
          .slice(-14)
      : []
  const todayIdx = dayIndex.get(cal.today)
  const todayDaily = todayIdx !== undefined && salesRow ? (salesRow.values[todayIdx] ?? null) : null
  // Per store only where there is more than one: with one store its windows
  // are the all-stores ones.
  const perStore =
    pnl && (pnl.daily.perStore ?? []).length > 1
      ? (pnl.daily.perStore ?? []).map((s) => ({
          storeId: s.storeId,
          storeName: s.storeName,
          windows: windowsFor(pnl, cal, s.storeId),
        }))
      : []

  const todayFacts: BriefFacts["today"] = elapsed
    ? {
        netSalesSoFar: elapsed.current,
        priorSameTime: elapsed.prior,
        against: elapsed.against,
        throughHour: elapsed.throughHour,
        perStore: stores.flatMap((s) => {
          const v = elapsed.perStore[s.id]
          return v ? [{ storeId: s.id, storeName: shortStoreName(s.name), netSalesSoFar: v.current, priorSameTime: v.prior }] : []
        }),
      }
    : todayDaily !== null
      ? { netSalesSoFar: todayDaily, priorSameTime: null, against: null, throughHour: null, perStore: [] }
      : null

  /* ── Other sections ─────────────────────────────────────────────────── */
  const topSellers = (top ?? []).map((t) => ({ itemName: t.itemName, qty: t.qty, revenue: t.revenue }))
  const priceMovers = (prices?.movers ?? [])
    .filter((m) => !m.spike && m.move !== 0)
    .sort((a, b) => b.latestAt.getTime() - a.latestAt.getTime())
    .slice(0, 6)
    .map((m) => ({
      itemId: m.id,
      name: plainName(m.name),
      unit: m.unit,
      latest: m.latest,
      median: m.median,
      change: m.latest - m.median,
      movePct: m.move,
      at: m.latestAt.toISOString().slice(0, 10),
    }))
  const invoiceFacts = invoices
    ? {
        inReview: invoices.n,
        sample: invoices.sample.map((i) => ({ id: i.id, vendor: i.vendorName, number: i.invoiceNumber ?? null, total: i.totalAmount })),
        newest: invoices.newest.map((s) => ({
          storeId: s.storeId,
          storeName: s.storeName,
          invoices: s.invoices.map((i) => ({
            id: i.invoiceId,
            vendor: i.vendor,
            number: i.invoiceNumber,
            date: i.date,
            total: i.totalAmount,
            isCredit: i.isCredit,
            items: [...(i.items ?? [])].sort((a, b) => b.total - a.total).slice(0, 3).map((x) => plainName(x.product)),
          })),
        })),
      }
    : null
  const inventoryFacts = inventory
    ? inventory.map((r) => ({
        storeId: r.storeId,
        storeName: r.storeName,
        countedOn: r.lastCount?.day ?? null,
        reorderNow: r.toOrderNow,
        reorderSoon: r.toOrderSoon,
        urgent: r.items.map((x) => ({ itemId: x.itemId, name: x.item, state: x.state, order: x.order, vendor: x.vendor })),
      }))
    : null
  const checkFacts = checks
    ? checks.stores.map((s) => ({
        storeName: s.storeName,
        onTimePct: s.onTimePct,
        missed: s.counts.missed,
        late: s.counts.late,
        open: s.counts.open,
      }))
    : null
  const crewFacts = crew
    ? crew.stores.flatMap((s) =>
        s.days.map((d) => ({
          storeName: s.storeName,
          date: d.date,
          scheduledHours: d.scheduledHours,
          shifts: d.shifts.length,
          openSlots: d.openSlots.length,
        })),
      )
    : null
  const weatherFacts = weather
    ? weather.stores.flatMap((s) =>
        s.days.map((d) => ({
          storeName: s.storeName,
          date: d.date,
          label: d.weather?.label ?? null,
          highF: d.weather?.highF ?? null,
          lowF: d.weather?.lowF ?? null,
          rainChancePct: d.weather?.maxRainChancePct ?? null,
        })),
      )
    : null

  const facts: BriefFacts = {
    businessDay: today,
    stores: stores.map((s) => ({ id: s.id, name: shortStoreName(s.name) })),
    today: todayFacts,
    windows,
    weeks,
    days,
    perStore,
    topSellers,
    priceMovers,
    invoices: invoiceFacts,
    inventory: inventoryFacts,
    checks: checkFacts,
    crew: crewFacts,
    weather: weatherFacts,
    caveats: pnl?.daily.caveats ?? [],
  }

  const pictures = buildPictures(facts)
  const text = renderBriefText(facts, cal, now, unavailable, Object.keys(pictures) as BriefPictureId[])
  const builtAt = new Date().toISOString()
  return {
    version: BRIEF_VERSION,
    accountId,
    businessDay: today,
    asOf: input.asOf ?? builtAt,
    builtAt,
    stamp: input.stamp,
    text,
    facts,
    pictures,
    cards: buildCards(facts),
    unavailable,
    buildMs: Math.round(performance.now() - startedAt),
  }
}

/* ── Pictures ──────────────────────────────────────────────────────────── */

const PICTURE_WORDS: Record<BriefPictureId, string> = {
  weeksSales: "bars: net sales for each of the last 8 weeks",
  weeksKept: "bars: kept (bottom line) for each of the last 8 weeks",
  days: "line: net sales per day, last 14 days",
  stores: "bars: net sales by store, last week",
  topSellers: "table: top sellers, last 7 days",
}

export function buildPictures(facts: BriefFacts): Partial<Record<BriefPictureId, Presentation>> {
  const out: Partial<Record<BriefPictureId, Presentation>> = {}
  const put = (id: BriefPictureId, p: Presentation | null) => {
    if (p) out[id] = p
  }
  put("weeksSales", barsOf("Net sales by week", facts.weeks.map((w) => w.label.replace("Week of ", "")), facts.weeks.map((w) => w.netSales), "money"))
  put("weeksKept", barsOf("Kept by week", facts.weeks.map((w) => w.label.replace("Week of ", "")), facts.weeks.map((w) => w.kept), "money"))
  put("days", lineOf("Net sales by day", facts.days.map((d) => dayWords(d.date).slice(0, 3) + " " + Number(d.date.slice(8))), facts.days.map((d) => d.netSales), "money"))
  if (facts.perStore.length > 1) {
    const withWeek = facts.perStore.filter((s) => s.windows.lastWeek)
    put("stores", barsOf("Net sales by store, last week", withWeek.map((s) => s.storeName), withWeek.map((s) => s.windows.lastWeek!.netSales), "money"))
  }
  put(
    "topSellers",
    tableOf(
      "Top sellers, last 7 days",
      [
        { key: "item", label: "Item" },
        { key: "qty", label: "Sold", numeric: true },
        { key: "revenue", label: "Sales", numeric: true },
      ],
      facts.topSellers,
      (r) => ({
        item: String(r.itemName ?? ""),
        qty: Number(r.qty ?? 0).toLocaleString("en-US"),
        revenue: money(Number(r.revenue ?? 0)),
      }),
    ),
  )
  return out
}

/* ── Cards for the start screen ───────────────────────────────────────── */

export function buildCards(facts: BriefFacts): BriefCard[] {
  const cards: BriefCard[] = []
  const t = facts.today
  const y = facts.windows.yesterday
  const ly = facts.windows.sameDayLastWeek
  if (t && t.netSalesSoFar !== null && t.priorSameTime !== null && t.priorSameTime > 0) {
    const c = change(t.netSalesSoFar, t.priorSameTime)!
    cards.push({
      id: "sales-today",
      value: money(t.netSalesSoFar),
      label: "Sales so far today",
      sub: `${signedPct(c)} vs ${comparisonWords(t.against)}`,
      tone: Math.abs(c) < 0.02 ? "neutral" : c > 0 ? "good" : "bad",
      question: "How are sales going today?",
    })
  } else if (y) {
    const c = ly ? change(y.netSales, ly.netSales) : null
    cards.push({
      id: "sales-yesterday",
      value: money(y.netSales),
      label: `${WEEKDAY[weekdayOf(y.from)]} sales`,
      sub: c === null ? dayWords(y.from) : `${signedPct(c)} vs prior ${WEEKDAY[weekdayOf(y.from)].slice(0, 3)}`,
      tone: c === null || Math.abs(c) < 0.02 ? "neutral" : c > 0 ? "good" : "bad",
      question: c !== null && c < 0 ? `Why was ${WEEKDAY[weekdayOf(y.from)]} down?` : `How did ${WEEKDAY[weekdayOf(y.from)]} go?`,
    })
  }

  const wtd = facts.windows.weekToDate
  const sdl = facts.windows.sameDaysLastWeek
  const lw = facts.windows.lastWeek
  const wb = facts.windows.weekBefore
  // The range in words, so "this week" can't be read as the Overview's
  // week-to-date, which includes today.
  const wtdWords = wtd && wtd.from === wtd.to ? "Monday" : "Mon to yesterday"
  const [cur, prev, what] = wtd && sdl ? [wtd, sdl, `Kept ${wtdWords}`] : [lw, wb, "Kept last week"]
  if (cur) {
    const diff = prev ? cur.kept - prev.kept : null
    cards.push({
      id: "kept-week",
      value: money(cur.kept),
      label: what,
      sub:
        diff === null
          ? `${money(cur.netSales)} net sales`
          : `${diff >= 0 ? "+" : "−"}${money(Math.abs(diff))} vs ${wtd && sdl ? "same days last week" : "the week before"}`,
      tone: diff === null || diff === 0 ? "neutral" : diff > 0 ? "good" : "bad",
      question:
        wtd && sdl
          ? `How much have we kept this week, ${wtdWords === "Monday" ? "on Monday" : "Monday to yesterday"}?`
          : "How much did we keep last week?",
    })
  }

  const low = facts.inventory?.some((s) => s.reorderNow !== null)
    ? facts.inventory.reduce((n, s) => n + (s.reorderNow ?? 0), 0)
    : null
  if (low !== null && low > 0) {
    cards.push({
      id: "inventory-low",
      value: String(low),
      label: "Items to order now",
      sub: facts.inventory!.flatMap((s) => s.urgent.map((u) => u.name)).slice(0, 2).join(", ") || "across stores",
      tone: "bad",
      question: "What do I need to order?",
    })
  } else if (facts.invoices && facts.invoices.inReview > 0) {
    cards.push({
      id: "invoices-review",
      value: String(facts.invoices.inReview),
      label: "Invoices to review",
      sub: facts.invoices.sample.map((s) => s.vendor).filter(Boolean).slice(0, 2).join(", ") || "need a look",
      tone: "neutral",
      question: "Which invoices need a look?",
    })
  } else if (low === 0) {
    cards.push({
      id: "inventory-ok",
      value: "0",
      label: "Items to order now",
      sub: "stock looks covered",
      tone: "good",
      question: "What should I order soon?",
    })
  } else if (y) {
    cards.push({
      id: "food-cost-yesterday",
      value: pct(y.foodCostPct),
      label: "Food cost yesterday",
      sub: `labor ${pct(y.laborPct)}`,
      tone: "neutral",
      question: "How were food and labor costs yesterday?",
    })
  }
  return cards.slice(0, 3)
}

/* ── The text the model reads ─────────────────────────────────────────── */

export function renderBriefText(
  facts: BriefFacts,
  cal: Calendar,
  now: Date,
  unavailable: string[],
  pictures: BriefPictureId[],
): string {
  const L: string[] = []
  const nowLa = now.toLocaleString("en-US", {
    timeZone: "America/Los_Angeles",
    weekday: "long",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  })
  L.push(`# BUSINESS BRIEF — built ${nowLa} (Los Angeles). Today is ${dayWords(cal.today)}.`)
  L.push(`Stores: ${facts.stores.map((s) => s.name).join(", ") || "none"}. Weeks run Monday to Sunday.`)
  L.push(`Definitions: net sales = sales after discounts and refunds, before tax. Kept = bottom line after food cost, commissions, labor, rent and other fixed costs. Labor % and food cost % are of net sales.`)
  if (unavailable.length > 0) {
    L.push(`NOT IN THIS BRIEF (failed to load, needMore for these): ${unavailable.join(", ")}.`)
  }

  L.push("", "## All stores")
  const t = facts.today
  if (t && t.netSalesSoFar !== null) {
    const through = t.throughHour !== null ? ` (through ${hourWords(t.throughHour)})` : ""
    const vs =
      t.priorSameTime !== null
        ? ` vs ${money(t.priorSameTime)} at ${comparisonWords(t.against)} (${signedPct(change(t.netSalesSoFar, t.priorSameTime))})`
        : ""
    L.push(`Today so far${through}: net sales ${money(t.netSalesSoFar)}${vs}. Today's costs are not final, so no kept/labor/food figure for today.`)
    if (t.perStore.length > 1) {
      for (const s of t.perStore) {
        L.push(
          `${s.storeName} today so far${through}: net sales ${money(s.netSalesSoFar)} vs ${money(s.priorSameTime)} at ${comparisonWords(t.against)} (${signedPct(change(s.netSalesSoFar, s.priorSameTime))})`,
        )
      }
    }
  } else {
    L.push("Today so far: no sales synced yet today.")
  }
  const w = facts.windows
  for (const key of ["yesterday", "sameDayLastWeek", "weekToDate", "sameDaysLastWeek", "lastWeek", "weekBefore"]) {
    if (w[key]) L.push(windowLine(w[key], { costs: true }))
  }
  const p1 = pairLine("Yesterday vs same day last week", w.yesterday, w.sameDayLastWeek)
  const p2 = pairLine(`This week so far (${weekToDateWords(cal)}) vs same days last week`, w.weekToDate, w.sameDaysLastWeek)
  const p3 = pairLine("Last week vs the week before", w.lastWeek, w.weekBefore)
  for (const p of [p1, p2, p3]) if (p) L.push(p)

  if (facts.weeks.length > 0) {
    L.push("", "## Last 8 weeks, all stores (Mon–Sun)")
    for (const wk of facts.weeks) L.push(`${wk.label}: net sales ${money(wk.netSales)}; kept ${money(wk.kept)}; labor ${pct(wk.laborPct)}; food cost ${pct(wk.foodCostPct)}`)
    const totalSales = facts.weeks.reduce((a, b) => a + b.netSales, 0)
    const totalKept = facts.weeks.reduce((a, b) => a + b.kept, 0)
    L.push(`8 weeks total: net sales ${money(totalSales)}; kept ${money(totalKept)}; average week net sales ${money(totalSales / facts.weeks.length)}`)
    const best = [...facts.weeks].sort((a, b) => b.netSales - a.netSales)[0]
    const worst = [...facts.weeks].sort((a, b) => a.netSales - b.netSales)[0]
    L.push(`Best week by sales: ${best.label} (${money(best.netSales)}). Weakest: ${worst.label} (${money(worst.netSales)}).`)
  }
  if (facts.days.length > 0) {
    L.push("", "## Net sales by day, last 14 days, all stores")
    L.push(facts.days.map((d) => `${dayWords(d.date)} ${money(d.netSales)}`).join("; "))
  }

  for (const s of facts.perStore) {
    L.push("", `## ${s.storeName}`)
    for (const key of ["yesterday", "sameDayLastWeek", "weekToDate", "sameDaysLastWeek", "lastWeek", "weekBefore"]) {
      if (s.windows[key]) L.push(windowLine(s.windows[key], { costs: true }))
    }
  }

  L.push("", "## Top sellers, last 7 days (by sales, all stores together; needMore for one store)")
  L.push(
    facts.topSellers.length > 0
      ? facts.topSellers.map((x, i) => `${i + 1}. ${x.itemName} — ${money(x.revenue)}, ${x.qty.toLocaleString("en-US")} sold`).join("\n")
      : "No menu sales synced for the last 7 days.",
  )

  L.push("", "## Ingredient price moves (latest delivered price vs its usual price, all stores together)")
  L.push(
    facts.priceMovers.length > 0
      ? facts.priceMovers
          .map((m) => `${m.name}: ${unitCost(m.latest)} a ${m.unit} on ${m.at}, usually ${unitCost(m.median)} (${m.change >= 0 ? "+" : "−"}${unitCost(Math.abs(m.change))}, ${signedPct(m.movePct)})`)
          .join("\n")
      : "No price moves.",
  )

  if (facts.invoices) {
    L.push("", "## Invoices needing a look")
    L.push(
      facts.invoices.inReview === 0
        ? "None in review."
        : `${facts.invoices.inReview} in review. Newest: ${facts.invoices.sample.map((s) => `${s.vendor}${s.number ? ` #${s.number}` : ""} ${money(s.total, { cents: true })}`).join("; ")}`,
    )
  }
  if (facts.invoices?.newest?.some((s) => s.invoices.length > 0)) {
    L.push("", "## Newest invoices at each store (newest first, by the date on the invoice; read from every invoice on record, not from a date range)")
    for (const s of facts.invoices.newest) {
      if (s.invoices.length === 0) {
        L.push(`${s.storeName}: no invoices on record.`)
        continue
      }
      L.push(`${s.storeName}:`)
      for (const i of s.invoices) {
        L.push(
          `- ${i.vendor}${i.number ? ` #${i.number}` : ""}, ${i.date ? dayWords(i.date) : "no date read"}, ${money(i.total, { cents: true })}${i.isCredit ? " (credit)" : ""}${i.items.length > 0 ? `; mostly ${i.items.join(", ")}` : ""}`,
        )
      }
      // The day's total, worked out here so the answer never has to add.
      const newest = s.invoices[0].date
      const same = s.invoices.filter((i) => i.date !== null && i.date === newest)
      if (newest && same.length > 1 && same.length < s.invoices.length) {
        L.push(`  ${same.length} invoices are dated ${dayWords(newest)}, together ${money(same.reduce((a, b) => a + b.total, 0), { cents: true })}.`)
      }
    }
  }
  if (facts.inventory) {
    L.push("", "## Inventory, what to order (the Inventory page's own list)")
    for (const s of facts.inventory) {
      if (s.reorderNow === null) {
        L.push(`${s.storeName}: not counted yet, so there is no order list for it. Say it has not been counted.`)
        continue
      }
      L.push(
        `${s.storeName} (counted ${s.countedOn}): ${s.reorderNow} to order now, ${s.reorderSoon} soon${
          s.urgent.length
            ? `. ${s.reorderNow > s.urgent.length ? "First on the list" : "To order now"}: ${s.urgent.map((u) => `${u.name} (${u.state}${u.order ? `, order ${u.order}` : ""}${u.vendor ? ` from ${u.vendor}` : ""})`).join("; ")}`
            : ""
        }`,
      )
    }
  }
  if (facts.checks && facts.checks.length > 0) {
    L.push("", "## Store checks, yesterday and today")
    for (const s of facts.checks) {
      L.push(`${s.storeName}: on time ${s.onTimePct === null ? "n/a" : `${s.onTimePct}%`}; ${s.missed} missed, ${s.late} late, ${s.open} still open`)
    }
  }
  if (facts.crew && facts.crew.length > 0) {
    L.push("", "## Crew schedule, today and tomorrow")
    for (const c of facts.crew) {
      L.push(`${c.storeName} ${dayWords(c.date)}: ${c.scheduledHours === null ? "schedule not synced" : `${c.shifts} shifts, ${c.scheduledHours} hours scheduled, ${c.openSlots} open slots`}`)
    }
  }
  if (facts.weather && facts.weather.length > 0) {
    L.push("", "## Weather, today and next 2 days")
    for (const x of facts.weather) {
      L.push(`${x.storeName} ${dayWords(x.date)}: ${x.label ?? "no reading"}${x.highF !== null ? `, high ${x.highF}°F` : ""}${x.lowF !== null ? `, low ${x.lowF}°F` : ""}${x.rainChancePct !== null ? `, rain chance ${x.rainChancePct}%` : ""}`)
    }
  }
  if (facts.caveats.length > 0) {
    L.push("", "## Caveats on the P&L figures")
    for (const c of facts.caveats) L.push(`- ${c}`)
  }
  L.push("", "## PICTURES you may show (id: what it draws)")
  L.push(pictures.length > 0 ? pictures.map((id) => `${id}: ${PICTURE_WORDS[id]}`).join("\n") : "none")
  return L.join("\n")
}
