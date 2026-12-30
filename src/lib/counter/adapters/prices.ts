import { invoiceHref } from "@/lib/counter/links"
import { overchargesIn, storeGapsIn } from "@/lib/counter/overcharge"
import { shortDay } from "@/lib/counter/when"
import { normalizeVendorName } from "@/lib/vendor-normalize"
import { count, money, plural, pluralWord, roughPct, unitCost } from "@/lib/counter/format"
import { loadPriceMoves, priceMoveWindows, VOLUME_DAYS } from "@/lib/counter/price-move"
import { loadShownUnits } from "@/lib/counter/adapters/shown-units"
import { eachWords, monthlyWords, moveInShownUnit, priceChangeWords, usualPriceWords } from "@/lib/counter/shown-unit"
import { plainName } from "@/lib/counter/plain-names"
import { counterToday } from "@/lib/counter/today"
import type { ChartSpec } from "@/lib/counter/chart-geometry"
import {
  classify,
  guardSection,
  type StreamedSections,
} from "@/lib/counter/adapters/types"
import { mapReady, type SectionData } from "@/lib/counter/section-data"
import { median } from "@/lib/counter/median"
import { getAccountStores } from "@/lib/account-stores"
import { shortStoreName } from "@/lib/checks/names"
import { listWords } from "@/lib/counter/bought-vs-sold-words"

/**
 * Price monitor — `P.prices` (`docs/counter/counter-prototype.html`).
 *
 * ## The prototype's idea is right; its numbers point the other way
 *
 * Its note — *"every price that moved, ranked by what the move actually costs
 * you"* — and its table header — *"ranked by what it costs you, not by
 * percentage"* — are the design, and this page keeps both. What it claims is
 * a basket up 9.4% and $1,284 of cost. Measured across the 44 ingredients
 * with at least three priced deliveries in 120 days, the basket is **down**:
 * net −$617 over thirty days at current volume.
 *
 * ## Which window you compare decides what you report
 *
 * The fry price oscillates between exactly $1.0370/lb and $1.7315/lb on an
 * identical 6 × 4.5 lb pack, across 37 deliveries. Comparing the last thirty
 * days against the thirty before straddles that step and reports **+67% and
 * $3,150 of cost** — at a moment when the price has come all the way back
 * down. Comparing the latest delivery against that ingredient's own trailing
 * median reports **−15.5% and −$860**, which is what is true today.
 *
 * So the move here is `latest vs trailing median of its own history`, not
 * window against window. "What does it cost me now" has a now in it.
 *
 * ## Ranking by percentage surfaces a parsing bug
 *
 * The biggest percentage move in the data is `keyston sanitizer multi quat
 * liq` at **+1,005%** — and it is not a price move. The same $96.69 case was
 * recorded once as `pack=1 size=21 GAL` and once as `pack=2 size=1 GAL`, so
 * one delivery costs $4.60/gal and the next $50.88/gal. `COST_SPIKE_THRESHOLD`
 * in `@/lib/invoice-line-shape` already catches it at 11× the median. The page
 * holds it out and says so, rather than dropping it silently or printing it.
 *
 * Nine of the 44 carry more than one pack shape against a single SKU. Those
 * are marked, not held out — a pack genuinely changes sometimes, and only the
 * ones that also breach the guard are excluded.
 *
 * See `docs/counter/measurements/2026-08-29-prices.md`.
 *
 * ## The move is not computed here
 *
 * It is `loadPriceMoves` (`@/lib/counter/price-move`), which every page that
 * prints a price move now reads. Two things changed when it moved there: the
 * latest price is spike-guarded the way booked costs are (a mis-parse is set
 * aside rather than compared), and the volume is in RECIPE units. It used to
 * be summed in the invoice's base unit and multiplied by a per-recipe-unit Δ,
 * which put an ingredient costed per ounce and billed by the pound 16× low.
 */

/** Ingredients drawn on the chart. */
const CHART_LINES = 3
/** Weeks the chart spans. */
const CHART_WEEKS = 12

interface Delivery {
  at: Date
  cost: number
  qty: number
}

interface Mover {
  id: string
  name: string
  /** What one is: "bottle", "lb". */
  unit: string
  recipes: number
  /** The trailing median — `PriceMove.baseline`. */
  median: number
  /** The spike-guarded latest — `PriceMove.latest`. */
  latest: number
  latestAt: Date
  /** A fraction. */
  move: number
  /** Bought in the last 30 days, worded: "240 bottles". */
  bought: string
  costs: number
  deliveries: number
  packVaries: boolean
  /** Held: even the guarded latest is beyond the spike threshold. */
  spike: boolean
  /** The newest reading the guard set aside, when it set one aside. */
  setAside: number | null
  history: Delivery[]
}

/** One bill line that charged well above the bills around it, when later bills did not. */
interface HighBill {
  name: string
  unit: string
  vendor: string
  bill: { id: string; number: string; line: number }
  at: Date
  cost: number
  usual: number
  extra: number
}

/** One item some stores pay more for than another store, bill after bill. */
interface StorePriceGap {
  /** Set against the low store's last bill, which is from weeks before the others'. */
  old: boolean
  name: string
  unit: string
  vendor: string
  low: StoreBill
  /** Dearest first. */
  high: StoreBill[]
  extra: number
}

interface StoreBill {
  store: string
  cost: number
  bill: HighBill["bill"]
  at: Date
  /** Dollars over the cheapest store's price in the window; null on the cheapest. */
  extra: number | null
  /** What the cheapest store paid on its nearest bill; null on the cheapest. */
  against: number | null
}

interface PriceData {
  movers: Mover[]
  highBills: HighBill[]
  storeGaps: StorePriceGap[]
  held: Mover[]
  /** Canonicals that could not be priced at all, and why. */
  unpriceable: number
  totalCanonicals: number
}

/* ── Load ─────────────────────────────────────────────────────────────── */

/**
 * The movers, off `loadPriceMoves` — the one function every page that prints
 * a price move reads (`@/lib/counter/price-move`). Nothing about the move is
 * computed here any more; this only ranks and shapes it.
 */
export async function loadPrices(
  accountId: string,
  opts: { asOf?: Date; storeIds?: string[] | null } = {},
): Promise<PriceData> {
  const [set, unitOf, stores] = await Promise.all([
    loadPriceMoves({ accountId, storeIds: opts.storeIds, asOf: opts.asOf ?? counterToday() }),
    loadShownUnits(accountId),
    getAccountStores(accountId),
  ])

  const moves = [...set.moves.values()].map((raw) => moveInShownUnit(raw, unitOf(raw)))
  const since = priceMoveWindows(opts.asOf ?? counterToday()).volumeSince.getTime()
  const highBills: HighBill[] = moves
    .flatMap((m) =>
      overchargesIn(m.readings)
        .filter((o) => o.back && o.reading.at.getTime() >= since)
        .map(({ reading, usual, extra }) => ({
          name: m.name,
          unit: m.recipeUnit,
          vendor: normalizeVendorName(reading.vendor ?? ""),
          bill: reading.bill,
          at: reading.at,
          cost: reading.cost,
          usual,
          extra,
        })),
    )
    .sort((a, b) => b.extra - a.extra)

  const storeName = new Map(stores.map((s) => [s.id, shortStoreName(s.name)]))
  const named = (g: { storeId: string; reading: { cost: number; bill: HighBill["bill"]; at: Date }; extra?: number; against?: number }): StoreBill => ({
    store: storeName.get(g.storeId) ?? "Another store",
    cost: g.reading.cost,
    bill: g.reading.bill,
    at: g.reading.at,
    extra: g.extra ?? null,
    against: g.against ?? null,
  })
  const storeGaps: StorePriceGap[] = moves
    // The market sets a produce price by the day, so two stores' bills never match.
    .filter((m) => !/produce/i.test(m.category ?? ""))
    .flatMap((m) =>
      storeGapsIn(m.readings, opts.asOf ?? counterToday()).map((g) => ({
        old: g.old,
        name: m.name,
        unit: m.recipeUnit,
        vendor: normalizeVendorName(g.high[0].reading.vendor ?? ""),
        low: named(g.low),
        high: g.high.map(named),
        extra: g.extra,
      })),
    )
    .sort((a, b) => b.extra - a.extra)

  const movers: Mover[] = moves.map((m) => ({
    id: m.id,
    name: m.name,
    unit: m.recipeUnit,
    recipes: m.recipes,
    median: m.baseline,
    latest: m.latest,
    latestAt: m.latestAt,
    move: m.move,
    bought: m.boughtText,
    costs: m.impact30,
    deliveries: m.readings.length,
    packVaries: m.packVaries,
    spike: m.held,
    setAside: m.setAside[0]?.cost ?? null,
    history: m.readings.map((r) => ({ at: r.at, cost: r.cost, qty: r.qty })),
  }))

  movers.sort((a, b) => Math.abs(b.costs) - Math.abs(a.costs))

  return {
    movers: movers.filter((m) => !m.spike),
    held: movers.filter((m) => m.spike),
    highBills,
    storeGaps,
    unpriceable: set.unpriceable,
    totalCanonicals: set.totalCanonicals,
  }
}

/* ── Shaping ──────────────────────────────────────────────────────────── */

/** The item behind a headline figure, by the name an owner says. */
export interface TopMove {
  name: string
  amount: string
  pct: string
}

export interface PriceHeadline {
  /** The moves add up to money saved, not spent. */
  saving: boolean
  net: string
  worst: TopMove | null
  best: TopMove | null
  /** Items whose case came in more than one size. */
  packs: { n: number; of: number }
}

function headlineOf(d: PriceData): PriceHeadline {
  const net = d.movers.reduce((s, m) => s + m.costs, 0)
  const top = (m: Mover | undefined): TopMove | null =>
    m ? { name: plainName(m.name), amount: money(Math.abs(m.costs)), pct: roughPct(m.move) } : null

  return {
    saving: net < 0,
    net: money(Math.abs(net)),
    worst: top(d.movers.find((m) => m.costs > 0)),
    best: top(d.movers.find((m) => m.costs < 0)),
    packs: { n: d.movers.filter((m) => m.packVaries).length, of: d.movers.length },
  }
}

export interface PriceChart {
  chart: ChartSpec
  meta: string
  note: string
}

function chartOf(d: PriceData): PriceChart {
  const drawn = d.movers.slice(0, CHART_LINES)
  const weekStart = (at: Date) => {
    const t = new Date(at)
    t.setUTCHours(0, 0, 0, 0)
    // Monday-start, like every other week Counter draws (`COUNTER_WEEK_STARTS_ON`).
    t.setUTCDate(t.getUTCDate() - ((t.getUTCDay() + 6) % 7))
    return t.toISOString().slice(0, 10)
  }

  const weeks: string[] = []
  const cursor = new Date()
  cursor.setUTCHours(0, 0, 0, 0)
  cursor.setUTCDate(cursor.getUTCDate() - ((cursor.getUTCDay() + 6) % 7))
  for (let i = CHART_WEEKS - 1; i >= 0; i--) {
    const w = new Date(cursor)
    w.setUTCDate(w.getUTCDate() - i * 7)
    weeks.push(w.toISOString().slice(0, 10))
  }

  const colors = ["var(--ct-accent)", "var(--ct-ink)", "var(--ct-ink-3)"]

  return {
    chart: {
      type: "line",
      h: 158,
      labels: weeks.map((w) => w.slice(5)),
      legend: true,
      alt: "Price by week, for the three ingredients whose moves cost the most",
      series: drawn.map((m, i) => {
        const byWeek = new Map<string, number[]>()
        for (const h of m.history) {
          const w = weekStart(h.at)
          byWeek.set(w, [...(byWeek.get(w) ?? []), h.cost])
        }
        // `null` is a gap: a week with no delivery is not a price of zero.
        const raw = weeks.map((w) => median(byWeek.get(w) ?? []) ?? null)
        // Indexed to the first week that has a price. Three ingredients priced
        // in $/lb, $/bun and $/bottle share no axis — plotted raw, the
        // cheapest is a flat line on the floor and the step this chart
        // exists to show is invisible. An index compares shape, which is the
        // only thing comparable across units.
        const first = raw.find((v) => v !== null) ?? null
        return {
          name: plainName(m.name),
          color: colors[i] ?? "var(--ct-ink-3)",
          data:
            first === null || first === 0
              ? raw
              : raw.map((v) => (v === null ? null : (100 * v) / first)),
          w: i === 0 ? 1.9 : 1.4,
        }
      }),
    },
    meta: `last ${count(CHART_WEEKS)} weeks, each starting at 100`,
    note:
      "Each line starts at 100, so 110 means the price is up 10% since then. A week with no delivery is a gap.",
  }
}

export interface MoverRow {
  key: string
  href: string
  name: string
  /** The bill's own words: finds the photo. */
  invoiceName: string
  was: string
  now: string
  /** "$1.64 to $1.79 a bottle". */
  change: string
  up: boolean
  /** "▲ 9%". */
  pct: string
  /** "240 bottles". */
  bought: string
  /** "Costs you $36 more a month"; "Under $1 a month" when it is too small to say. */
  monthly: string
  /** The same as a figure and the words under it: "$36", "more a month". */
  amount: string
  amountNote: string
  /** The size of it in dollars, for a bar's length. */
  dollars: number
  /** "in 5 recipes", "in no recipe". */
  recipes: string
  packVaries: boolean
}

export interface PriceMovers {
  /** Every item whose price moved, biggest money first. */
  rows: MoverRow[]
  note: string
}

function moversOf(d: PriceData): PriceMovers {
  const guarded = d.movers.filter((m) => m.setAside !== null)
  const names = (list: string[]) => list.slice(0, 3).join(", ") + (list.length > 3 ? " and more" : "")

  return {
    rows: d.movers.map((m) => ({
      key: m.id,
      // The ingredient page is the deep dive: every delivery, every vendor,
      // every recipe the move reaches.
      href: `/dashboard/ingredients/${m.id}`,
      name: plainName(m.name),
      invoiceName: m.name,
      was: unitCost(m.median),
      now: unitCost(m.latest),
      change: priceChangeWords(m.median, m.latest, m.unit),
      up: m.move > 0,
      pct: m.move === 0 ? "Same" : `${m.move > 0 ? "▲" : "▼"} ${roughPct(m.move)}`,
      bought: m.bought,
      monthly: monthlyWords(m.costs) ?? "Under $1 a month",
      amount: Math.abs(m.costs) < 0.5 ? "Under $1" : money(Math.abs(m.costs)),
      amountNote: Math.abs(m.costs) < 0.5 ? "a month" : m.costs > 0 ? "more a month" : "saved a month",
      dollars: Math.round(Math.abs(m.costs)),
      recipes: m.recipes === 0 ? "in no recipe" : `in ${plural(m.recipes, "recipe")}`,
      packVaries: m.packVaries,
    })),
    note:
      `Biggest money first, at what you bought in the last ${count(VOLUME_DAYS)} days. The first price is what you usually pay.` +
      (guarded.length === 0
        ? ""
        : ` We skipped a newer price that looked misread on ${names(guarded.map((m) => `${plainName(m.name)} (${unitCost(m.setAside!)} a ${m.unit})`))}.`) +
      (d.held.length === 0
        ? ""
        : ` ${names(d.held.map((m) => plainName(m.name)))} ${pluralWord(d.held.length, "is", "are")} left out: the price moved too far to be real. Check the case size on the bill.`),
  }
}

export interface AskRow {
  key: string
  href: string
  name: string
  invoiceName: string
  /** "Sysco, Dec 21, bill 145622584". */
  where: string
  /** "$47.25 a case, usually $28.00". */
  price: string
  pct: string
  /** "$128". */
  extra: string
}

/** One store's bill for an item another store pays less for. */
export interface StoreGapRow {
  key: string
  href: string
  /** "20 oz cups: Glendale and Van Nuys pay more than Hollywood". One heading over its stores' bills. */
  group: string
  invoiceName: string
  name: string
  store: string
  where: string
  /** "$83.45 a case". */
  price: string
  /** "▲ 27%", null on the store that pays least. */
  pct: string | null
  /** "$128", null on the store that pays least. */
  extra: string | null
}

export interface PriceAsks {
  rows: AskRow[]
  stores: StoreGapRow[]
  /** What they come to together. */
  total: string
}

function asksOf(d: PriceData): PriceAsks {
  return {
    rows: d.highBills.map((h) => ({
      key: `${h.bill.id}:${h.bill.line}`,
      href: invoiceHref(h.bill.id),
      name: plainName(h.name),
      invoiceName: h.name,
      where: `${h.vendor}, ${shortDay(h.at)}, bill ${h.bill.number}`,
      price: usualPriceWords(h.cost, h.usual, h.unit),
      pct: `▲ ${roughPct((h.cost - h.usual) / h.usual)}`,
      extra: money(h.extra),
    })),
    stores: d.storeGaps.flatMap((g) => {
      const name = plainName(g.name)
      const group = `${name}: ${listWords(g.high.map((h) => h.store))} ${g.high.length === 1 ? "pays" : "pay"} more than ${g.low.store}${g.old ? ` paid on ${shortDay(g.low.at)}` : ""}`
      return [...g.high, g.low].map((b) => ({
        key: `${b.bill.id}:${b.bill.line}`,
        href: invoiceHref(b.bill.id),
        group,
        invoiceName: g.name,
        name,
        store: b.store,
        where: `${g.vendor}, ${shortDay(b.at)}, bill ${b.bill.number}`,
        price: `${unitCost(b.cost)}${eachWords(g.unit)}`,
        pct: b.against === null ? null : `▲ ${roughPct((b.cost - b.against) / b.against)}`,
        extra: b.extra === null ? null : money(b.extra),
      }))
    }),
    total: money(d.highBills.reduce((t, h) => t + h.extra, 0)),
  }
}

export interface PriceSections {
  /** Bills worth asking the vendor about. */
  asks: SectionData<PriceAsks>
  headline: SectionData<PriceHeadline>
  chart: SectionData<PriceChart>
  movers: SectionData<PriceMovers>
}

export function getPriceSectionPromises(accountId: string): StreamedSections<PriceSections> {
  const dataP = classify(() => loadPrices(accountId), {
    retryAction: "retryPrices",
    isEmpty: (d) => d.movers.length === 0 && d.held.length === 0,
    /*
     * Two causes, two answers — and `no_match` was neither.
     *
     * `loadPrices()` takes the account and nothing else: not the reader's
     * range, not the store scope. Its window is a fixed `HISTORY_DAYS`  (`@/lib/counter/price-move`)
     * trailing one. So "Widen either to see figures" pointed at two controls
     * that cannot reach this section, on the page whose whole subject is what
     * things cost.
     *
     * With no catalogue there is nothing to price and the answer is about
     * invoices. With a catalogue but nothing priced, the catalogue is fine and
     * the answer is about the window.
     */
    emptyReason: (d) => (d.totalCanonicals === 0 ? "no_ingredients" : "nothing_received"),
  })
  const s = <T,>(f: (d: PriceData) => T) =>
    guardSection(dataP.then((sd) => mapReady(sd, f)), "retryPrices")
  return {
    headline: s(headlineOf),
    chart: s(chartOf),
    movers: s(moversOf),
    asks: s(asksOf),
  }
}

