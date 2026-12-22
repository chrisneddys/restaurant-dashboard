import type { PriceMove } from "@/lib/counter/price-move"
import { count, money, plural, unitCost } from "@/lib/counter/format"
import { plainName } from "@/lib/counter/plain-names"
import { priceWords, type ShownMove } from "@/lib/counter/shown-unit"
import type { DisplayUnit } from "@/lib/counter/inventory-plain"
import type { Vs } from "@/components/counter/ui"

/**
 * Ingredients made plain (owner's go 2026-11-28, mock
 * https://claude.ai/artifact/XKRkNUFwGHJEDV3bZm8REB). Pure: the adapter hands
 * over what it loaded and this works out every word and figure the five tabs
 * print, so the desk, the phone and the tests read the same arithmetic.
 *
 * ## Whose figures
 *
 * - **A price move and its money are `@/lib/counter/price-move`'s**, the one
 *   function that owns them: the latest cost per recipe unit against its own
 *   trailing 120-day median, and that difference times what was bought in the
 *   last 30 days. Nothing here recomputes either. That is why the words are
 *   "than usual", not "since September": the baseline is a median.
 * - **The price line** is drawn from the same move's readings (12 weekly
 *   medians, each week carrying the last one forward when nothing was
 *   invoiced). It is a picture of the readings the move was taken from, never
 *   a second move.
 * - **Spend** is invoice-line money by day, summed here into the last 30 days,
 *   the 30 before, 12 weeks, groups, stores and vendors. All of it comes from
 *   one load over 84 days (query rules: load the widest span once and slice).
 *
 * None of these follow the page's date control. A one-day range has no 30
 * days to sum and no history to draw, so each block names its own window.
 */

/** A move smaller than this reads "held its price". The catalogue's own bar. */
const FLAT_PCT = 2
/** Weeks on the spend bars and on each price line. */
export const PLAIN_WEEKS = 12
/** Photo cards on Summary. */
const MOVER_CARDS = 5
/** Rows in each Prices list before "Show all". */
export const PRICE_ROWS = 8
/** Pantry cards before "Show all". */
export const PANTRY_CARDS = 16
/** Named slices in the spend ring; the rest is "Everything else". */
const MIX_SLICES = 5

const DAY_MS = 86_400_000

/** One day × store × vendor × group of invoice-line money. */
export interface SpendCell {
  /** Whole days before the page's business day; 0 is today. */
  ago: number
  storeName: string | null
  vendor: string
  /** The ingredient's group; null when the line matched none or the ingredient has no group. */
  group: string | null
  matched: boolean
  spend: number
}

export interface PantryInput {
  id: string
  name: string
  category: string | null
  recipes: number
  /** Booked cost per recipe unit. */
  cost: number | null
  /** The unit it is shown in (`shown-unit.ts`); null when it has no recipe unit. */
  shown: DisplayUnit | null
}

export interface UnmatchedInput {
  lines: number
  spend: number
  /** Products, not spellings — the inbox's clusters. */
  products: number
  biggest: string | null
}

export interface IngredientsPlainInput {
  /** The page's business day at 00:00 UTC (`priceMoveWindows(asOf).day`). */
  day: Date
  total: number
  costed: number
  recipes: number
  /** In the shown unit already (`moveInShownUnit`). */
  moves: ShownMove[]
  spend: SpendCell[]
  pantry: PantryInput[]
  unmatched: UnmatchedInput
}

export interface PlainMover {
  id: string
  name: string
  invoiceName: string
  up: boolean
  /** The move as a fraction, `price-move`'s own figure. */
  move: number
  pctText: string
  impact: number
  impactText: string
  /** Cost of one shown unit (a bottle, a bag) now, and the usual (median) one. */
  now: number
  usual: number
  nowText: string
  usualText: string
  unit: string
  recipes: number
  /** Cost of one shown unit, one per week, oldest first. */
  series: number[]
  /** Volume over the last 30 days, worded. */
  bought: string
  ariaLabel: string
}

export interface PlainBar {
  key: string
  title: string
  value: string
  amount: number
  /** 0..100 of the largest. */
  fill: number
}

export interface PlainSlice {
  key: string
  name: string
  value: string
  share: number
  /** A CSS class suffix picking a Counter token. */
  tone: "1" | "2" | "3" | "4" | "5" | "warn" | "rest"
}

export interface PlainWeek {
  key: string
  label: string
  value: number
  top: string
  ariaLabel: string
}

export interface PlainPantryItem {
  id: string
  name: string
  invoiceName: string
  group: string
  costText: string
  recipes: number
}

export interface PlainFix {
  key: string
  tone: "warn" | "bad"
  what: string
  why: string
}

export interface IngredientsPlain {
  sentence: string
  big: { label: string; value: string | null; vs?: Vs; missing?: string }
  ring: { costed: number; total: number; label: string }
  statuses: Array<{ tone: "good" | "warn" | "bad"; text: string }>
  movers: PlainMover[]
  up: PlainMover[]
  down: PlainMover[]
  heldCount: number
  weeks: PlainWeek[]
  weeksNote: string
  mix: PlainSlice[]
  mixTotal: string
  stores: PlainBar[]
  vendors: PlainBar[]
  flow: { vendors: Array<{ name: string; value: string }>; total: number; costed: number; recipes: number }
  pantry: PlainPantryItem[]
  groups: string[]
  fixes: PlainFix[]
}

const shortDate = (d: Date) =>
  d.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" })

const pctWord = (fraction: number) => `${Math.abs(fraction * 100).toFixed(0)}%`

const perUnit = (v: number, unit: string) => `${unitCost(v)} a ${unit}`

/** "−$6,574" / "+$345": a signed figure for a change, never brackets. */
function signedMoney(v: number): string {
  const body = money(Math.abs(v))
  return v < 0 ? `−${body}` : `+${body}`
}

/** Weekly medians of a move's readings, the last `PLAIN_WEEKS` weeks, oldest first. */
export function weeklySeries(move: Pick<PriceMove, "readings">, day: Date): number[] {
  const buckets: number[][] = Array.from({ length: PLAIN_WEEKS }, () => [])
  for (const r of move.readings) {
    const ago = Math.floor((day.getTime() - r.at.getTime()) / DAY_MS)
    const week = Math.floor(ago / 7)
    if (week < 0 || week >= PLAIN_WEEKS) continue
    buckets[PLAIN_WEEKS - 1 - week].push(r.cost)
  }
  const med = (xs: number[]) => {
    const s = [...xs].sort((a, b) => a - b)
    const m = Math.floor(s.length / 2)
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2
  }
  const out: Array<number | null> = buckets.map((b) => (b.length ? med(b) : null))
  // Before the first invoiced week the line starts at the oldest reading in
  // the history, so a line never begins on an invented zero.
  const older = move.readings.filter((r) => Math.floor((day.getTime() - r.at.getTime()) / DAY_MS) >= PLAIN_WEEKS * 7)
  let last: number | null = older.length ? older[older.length - 1].cost : (out.find((v) => v !== null) ?? null)
  return out.map((v) => {
    if (v !== null) last = v
    return last ?? 0
  })
}

function moverOf(m: ShownMove, day: Date): PlainMover {
  const name = plainName(m.name)
  const up = m.latest > m.baseline
  const unit = m.recipeUnit
  return {
    id: m.id,
    name,
    invoiceName: m.name,
    up,
    move: m.move,
    pctText: `${up ? "▲" : "▼"} ${pctWord(m.move)}`,
    impact: m.impact30,
    impactText: signedMoney(m.impact30),
    now: m.latest,
    usual: m.baseline,
    nowText: perUnit(m.latest, unit),
    usualText: perUnit(m.baseline, unit),
    unit,
    recipes: m.recipes,
    series: weeklySeries(m, day),
    bought: `${m.boughtText} in 30 days`,
    ariaLabel:
      `${name}: ${perUnit(m.latest, unit)}, ${pctWord(m.move)} ${up ? "more" : "less"} than usual, ` +
      `${up ? "costing" : "saving"} about ${money(Math.abs(m.impact30))} a month`,
  }
}

const sumOf = (cells: SpendCell[]) => cells.reduce((t, c) => t + c.spend, 0)

function barsOf(entries: Array<[string, number]>): PlainBar[] {
  const rows = entries.filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1])
  const max = rows[0]?.[1] ?? 0
  return rows.map(([k, v]) => ({
    key: k,
    title: k,
    value: money(v),
    amount: v,
    fill: max > 0 ? Math.round((v / max) * 100) : 0,
  }))
}

function grouped(cells: SpendCell[], keyOf: (c: SpendCell) => string): Array<[string, number]> {
  const m = new Map<string, number>()
  for (const c of cells) m.set(keyOf(c), (m.get(keyOf(c)) ?? 0) + c.spend)
  return [...m]
}

export function ingredientsPlainOf(d: IngredientsPlainInput): IngredientsPlain {
  const last30 = d.spend.filter((c) => c.ago >= 0 && c.ago < 30)
  const prior30 = d.spend.filter((c) => c.ago >= 30 && c.ago < 60)
  const spend30 = sumOf(last30)
  const spendPrior = sumOf(prior30)
  // The 30 days before are only a fair comparison when invoices reach back
  // that far; an account a month old has nothing to compare against.
  const hasPrior = d.spend.some((c) => c.ago >= 55)

  const moving = d.moves.filter((m) => !m.held && Math.abs(m.move * 100) >= FLAT_PCT && m.volume30 > 0)
  const byImpact = [...moving].sort((a, b) => Math.abs(b.impact30) - Math.abs(a.impact30))
  const movers = byImpact.slice(0, MOVER_CARDS).map((m) => moverOf(m, d.day))
  const up = moving.filter((m) => m.latest > m.baseline).sort((a, b) => b.impact30 - a.impact30).map((m) => moverOf(m, d.day))
  const down = moving.filter((m) => m.latest < m.baseline).sort((a, b) => a.impact30 - b.impact30).map((m) => moverOf(m, d.day))
  const heldCount = d.moves.filter((m) => !m.held && Math.abs(m.move * 100) < FLAT_PCT).length

  // The sentence names the dearest rise and the biggest saving, by money.
  const rise = up[0]
  const fall = down[0]
  const parts: string[] = []
  const many = (n: string) => /s$/i.test(n)
  if (fall)
    parts.push(
      `${fall.name} ${many(fall.name) ? "are" : "is"} ${pctWord(fall.move)} cheaper than usual, ` +
        `saving about ${money(Math.abs(fall.impact))} a month.`,
    )
  if (rise)
    parts.push(
      `${rise.name} ${many(rise.name) ? "cost" : "costs"} ${pctWord(rise.move)} more than usual, ` +
        `about ${money(rise.impact)} a month.`,
    )
  const sentence =
    parts.length > 0
      ? parts.join(" ")
      : d.moves.length > 0
        ? `Prices are steady: nothing you buy is more than ${FLAT_PCT}% from its usual price.`
        : `No ingredient has enough invoices yet to tell whether its price moved.`

  const vs: Vs | undefined =
    hasPrior && spendPrior > 0
      ? {
          change: `${spend30 >= spendPrior ? "▲" : "▼"} ${pctWord((spend30 - spendPrior) / spendPrior)}`,
          // Neutral: more supplies is mostly more sales, not a price problem.
          tone: "flat",
          against: `vs the 30 days before (${money(spendPrior)})`,
        }
      : undefined

  const weeks: PlainWeek[] = Array.from({ length: PLAIN_WEEKS }, (_, i) => {
    const w = PLAIN_WEEKS - 1 - i
    const start = new Date(d.day.getTime() - (w * 7 + 6) * DAY_MS)
    const value = sumOf(d.spend.filter((c) => Math.floor(c.ago / 7) === w && c.ago >= 0))
    return {
      key: `w${w}`,
      label: shortDate(start),
      value,
      top: value >= 1000 ? `$${(value / 1000).toFixed(value >= 10000 ? 0 : 1)}k` : money(value),
      ariaLabel: `Week of ${shortDate(start)}: ${money(value)}`,
    }
  })
  const lowest = [...weeks].sort((a, b) => a.value - b.value)[0]
  const highest = [...weeks].sort((a, b) => b.value - a.value)[0]

  // The ring of where the money went: the five largest groups, the lines that
  // match no ingredient yet (labelled, never folded into a group), the rest.
  const groupTotals = grouped(
    last30.filter((c) => c.matched),
    (c) => c.group ?? "No group yet",
  ).sort((a, b) => b[1] - a[1])
  const unmatched30 = sumOf(last30.filter((c) => !c.matched))
  const named = groupTotals.slice(0, MIX_SLICES)
  const rest = groupTotals.slice(MIX_SLICES).reduce((t, [, v]) => t + v, 0)
  const tones: PlainSlice["tone"][] = ["1", "2", "3", "4", "5"]
  const share = (v: number) => (spend30 > 0 ? v / spend30 : 0)
  const mix: PlainSlice[] = [
    ...named.map(([k, v], i) => ({ key: k, name: k, value: money(v), share: share(v), tone: tones[i] })),
    ...(unmatched30 > 0
      ? [{ key: "unmatched", name: "Not matched yet", value: money(unmatched30), share: share(unmatched30), tone: "warn" as const }]
      : []),
    ...(rest > 0 ? [{ key: "rest", name: "Everything else", value: money(rest), share: share(rest), tone: "rest" as const }] : []),
  ].filter((s) => s.share > 0)

  const stores = barsOf(grouped(last30, (c) => c.storeName ?? "No store on the invoice"))
  const vendors = barsOf(grouped(last30, (c) => c.vendor))

  const groups = [
    ...new Set(
      d.pantry
        .filter((p) => p.cost !== null && p.shown)
        .map((p) => p.category ?? "No group yet"),
    ),
  ].sort()
  const pantry = d.pantry
    .filter((p) => p.cost !== null && p.shown)
    .sort((a, b) => b.recipes - a.recipes || a.name.localeCompare(b.name))
    .map((p) => ({
      id: p.id,
      name: plainName(p.name),
      invoiceName: p.name,
      group: p.category ?? "No group yet",
      costText: priceWords(p.cost!, p.shown!),
      recipes: p.recipes,
    }))

  const uncosted = d.total - d.costed
  const held = d.moves.filter((m) => m.held)
  const packs = d.moves.filter((m) => !m.held && m.packVaries)
  const odd = [...held, ...packs]
  const names = (ms: PriceMove[]) => ms.slice(0, 3).map((m) => plainName(m.name)).join(", ")
  const fixes: PlainFix[] = []
  if (d.unmatched.lines > 0)
    fixes.push({
      key: "unmatched",
      tone: "warn",
      what: `${plural(d.unmatched.lines, "invoice line")} match no ingredient`,
      why:
        `${money(d.unmatched.spend)} that food cost cannot see yet, from ${plural(d.unmatched.products, "product")}` +
        (d.unmatched.biggest ? `. The biggest is “${d.unmatched.biggest}”.` : "."),
    })
  if (uncosted > 0)
    fixes.push({
      key: "uncosted",
      tone: "warn",
      what: `${plural(uncosted, "ingredient")} ${uncosted === 1 ? "has" : "have"} no cost yet`,
      why: "Recipes that use them show the cost as missing, never as $0.",
    })
  if (odd.length > 0)
    fixes.push({
      key: "odd",
      tone: "bad",
      what: `${plural(odd.length, "price")} ${odd.length === 1 ? "looks" : "look"} wrong`,
      why: [
        held.length > 0
          ? `${names(held)}: a price far from usual, so its move is left out.`
          : null,
        packs.length > 0
          ? `${names(packs)}: the same product came in under more than one pack size, so check its move before trusting it.`
          : null,
      ]
        .filter(Boolean)
        .join(" "),
    })

  const statuses: IngredientsPlain["statuses"] = []
  statuses.push(
    uncosted === 0
      ? { tone: "good", text: "Every ingredient has a cost" }
      : { tone: "warn", text: `${plural(uncosted, "ingredient")} without a cost` },
  )
  if (d.unmatched.lines > 0) statuses.push({ tone: "warn", text: `${money(d.unmatched.spend)} of lines not matched` })

  const vendorsByMoney = vendors.slice(0, 4)

  return {
    sentence,
    big: {
      label: "Supplies, last 30 days",
      value: d.spend.length === 0 ? null : money(spend30),
      vs,
      missing: d.spend.length === 0 ? "No invoices in the last 12 weeks" : !hasPrior ? "Not 60 days of invoices yet to compare" : undefined,
    },
    ring: { costed: d.costed, total: d.total, label: `${count(d.costed)} of ${count(d.total)} costed` },
    statuses,
    movers,
    up,
    down,
    heldCount,
    weeks,
    weeksNote:
      highest && lowest && highest.value > 0
        ? `Highest the week of ${highest.label} (${money(highest.value)}), lowest the week of ${lowest.label} (${money(lowest.value)}).`
        : "",
    mix,
    mixTotal: money(spend30),
    stores,
    vendors,
    flow: {
      vendors: vendorsByMoney.map((v) => ({ name: v.title, value: v.amount >= 1000 ? `$${(v.amount / 1000).toFixed(1)}k` : v.value })),
      total: d.total,
      costed: d.costed,
      recipes: d.recipes,
    },
    pantry,
    groups,
    fixes,
  }
}
