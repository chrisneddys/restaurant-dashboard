import { getAllStoresPnL } from "@/app/actions/store/pnl-actions"
import type { AllStoresPnLResult } from "@/app/actions/store/pnl-types"
import { buildPeriods, type Period, type PnLRow } from "@/lib/pnl"
import { primeCost, type PrimeCost } from "@/lib/counter/prime-cost"
import {
  addCommission,
  NO_COMMISSION,
  type CommissionTotals,
} from "@/lib/counter/commission-core"
import {
  bucketFor,
  COUNTER_WEEK_STARTS_ON,
  comparisonWindows,
  dayCount,
  toQueryBounds,
  type Bucket,
  type ComparisonId,
  type DateRange,
  type WeekWindow,
} from "@/lib/counter/date-range"

/**
 * The statement, once.
 *
 * Every Counter surface that prints a dollar of sales prints it from here.
 * The Overview's headline, its bars, its store cards and the denominator of
 * every percent beside them already came from ONE `getAllStoresPnL` call —
 * that rule was written in `adapters/overview.ts`'s module comment and held
 * only for as long as the Overview was the only page. The P&L prints the same
 * dollars. A page that loaded them itself would bring note 60 back, and not as
 * a formula difference this time — `prime-cost.ts` closed that door — but as a
 * BOUNDS or a ROLLUP difference upstream of any formula: a second query with
 * its own end-of-day, or an answer covering a different set of stores.
 *
 * So the rule is now structural: this module makes the call, and the pages
 * consume what it returns.
 *
 * ## Three things this owes its callers, each learned the hard way
 *
 * - **A single store is READ OUT of the all-stores call.** `getStorePnL`
 *   publishes no labour TOTAL — labour is one `PnLRow` among twenty — while
 *   `getAllStoresPnL` publishes `cogsValue` and `laborValue` per store AND
 *   combined, from one already-cached query. One call shape is the only way a
 *   group total and a single-store figure cannot end up over different
 *   denominators.
 * - **`marginPct` is `null` with no sales, never `0`.** Zero reads as
 *   break-even; a pre-open store spending on fit-out would print a perfect
 *   score rather than an absent one. `format.ts` prints null as an em-dash.
 *   `<= 0` rather than `=== 0`, for the same reason `primeCost` uses it: a
 *   range of pure refunds divides by a negative and reads as a triumph.
 * - **`otherOperating` is clamped at zero.** It is a REMAINDER
 *   (`fixedCosts − labour − rent`), and when a store carries no towels,
 *   cleaning or custom lines the two sides are equal in theory and ~1e-12
 *   apart in practice. A cascade of positive subtractions renders that as
 *   `-$0.00`.
 *
 * ## What this module does NOT decide
 *
 * Whether a figure is fit to PRINT. `laborValue` of zero over a range with
 * sales is a store whose labour is neither posted nor configured, and the
 * Overview withholds its labour and prime cells on exactly that test — but
 * that is a decision about a cell, not about the statement, and it stays at
 * the surface that renders the cell. This module reports what the rollup says.
 */

/** `getAllStoresPnL`'s own vocabulary for how the range is bucketed. */
export type Granularity = "daily" | "weekly" | "monthly"

const GRANULARITY_FOR: Record<Bucket, Granularity> = {
  day: "daily",
  week: "weekly",
  month: "monthly",
}

/**
 * The buckets a range implies — `bucketFor`'s answer, in the rollup's words.
 *
 * Exported because a COMPARISON window must be loaded at the SELECTED range's
 * granularity, not at its own. `comparisonRange(r, "weekday")` returns a
 * window containing four occurrences, which derives "weekly" from itself; a
 * weekly series drawn as the dashed reference under daily bars is a chart
 * comparing two different things. So the caller works the granularity out once
 * and passes it to both loads.
 */
export function granularityFor(range: DateRange): Granularity {
  return GRANULARITY_FOR[bucketFor(range)]
}

/**
 * The cascade an owner reads, top to bottom.
 *
 * The costs and the last line agree by construction:
 * `gross − commissions − cardFees − cogs − labour − occupancy − otherOperating` IS
 * `bottomLine`, because `computeStorePnL` subtracts exactly those and
 * `otherOperating` is what is left of `fixedCosts` once labour and rent are
 * taken out of it. Do not re-derive `bottomLine` here from the parts — the
 * rollup states it, and a second derivation is a second number.
 */
export interface StatementLines {
  /**
   * NET SALES — gross less discounts and refunds, tax excluded. Every surface
   * prints it as "Net sales"; the field keeps its old name because twenty
   * modules read it. It is the denominator of every percent on the statement.
   */
  grossSales: number
  /** Gross sales BEFORE discounts and refunds: channel sales plus service charges. */
  salesBeforeDiscounts: number
  /** Discounts given, as a POSITIVE amount taken off gross. */
  discounts: number
  /** Refunds and adjustments, as a POSITIVE amount taken off gross (negative if adjustments added money). */
  refunds: number
  /** Sales tax collected. Not in any line above or below — printed for information. */
  taxCollected: number
  /** Cash taken out of the tills, POSITIVE; cash put in; tips. In no line above or below. */
  tillPaidOut?: number
  tillPaidIn?: number
  tips?: number
  /** Card processing fees on register and website sales, as a POSITIVE cost. */
  cardFees?: number
  /** Net-sales less net-after-commissions, as a POSITIVE cost. */
  commissions: number
  /** What `commissions` is made of: recorded vs estimated, and orders no rate covers. */
  commission: CommissionTotals
  cogsValue: number
  /** The whole blended wage bill — see `prime-cost.ts`'s "WHICH LABOUR". */
  laborValue: number
  /** Rent. Named for the line an owner reads, not for the column it comes from. */
  occupancy: number
  /** Towels, cleaning and any custom fixed expense: the remainder, clamped. */
  otherOperating: number
  bottomLine: number
  /** `null` with no sales — never `0`. See the module note. */
  marginPct: number | null
  /**
   * A FRACTION, not a percent — `getAllStoresPnL` divides and does not scale.
   *
   * These are the rollup's own ratios, carried through rather than recomputed.
   * For the ROUNDED percentages a page prints beside the prime-cost ceiling,
   * read `prime` — one figure, one owner, at whatever precision is wanted.
   */
  cogsPct: number
  laborPct: number
  /** Store-days that sold with no labor reading — labor counted as nothing on them. */
  laborMissingDays: number
  /** Store-days that sold with no Harri reading, labor filled from the monthly budget: an estimate. */
  laborEstimatedDays: number
  /** Store-days that sold with no recipe-cost rows at all: food counted as nothing on them. */
  cogsMissingDays: number
  /** Sales on items whose food cost is not fully counted (no recipe, or unpriced ingredients). */
  uncostedSales: number
}

export interface StoreStatement extends StatementLines {
  storeId: string
  storeName: string
  /** Whether this store's file carries both a labour budget and a rent. */
  fixedCostsConfigured: boolean
  /** On this store's own denominator. */
  prime: PrimeCost
  /** This store's P&L, bucket by bucket. */
  rows: PnLRow[]
  /** This store's lines per period of the load (per day on a daily load). Absent on built-up statements. */
  periodLines?: StatementLines[]
}

export interface Statement extends StatementLines {
  /** Calendar days in the range asked for. */
  days: number
  prime: PrimeCost
  /**
   * The stores behind the lines above, and only those: filtered to the
   * selection, so a single-store statement holds exactly one entry whose lines
   * ARE the lines above it. Every figure here sums to its headline (note 39).
   */
  perStore: StoreStatement[]
  /**
   * EVERY store the rollup answered for, whatever the selection — the same
   * call's whole answer, not a second query.
   *
   * `perStore` is the right list for a section that must sum to the headline
   * above it, and the wrong one for a section that is ABOUT the stores: the
   * P&L's "By store" table lists all three stores while the rest of the page
   * is scoped to one, because the reader's question there is which stores are
   * in the statement and which are not. Deriving that from a second
   * `getAllStoresPnL` call with `storeId: null` would be a second set of
   * bounds and a second rollup for one page — exactly the shape note 60 came
   * back through — so it is taken off the call already made.
   *
   * Identical to `perStore` when nothing is selected. Populated even when the
   * selected store is not on the account (`storeNotFound`), because "which
   * stores does this account have" is still an answer, and it is the one that
   * tells the reader what they can look at instead.
   */
  allStores: StoreStatement[]
  /**
   * A `storeId` the rollup has no row for. The lines are zeroed and `perStore`
   * is empty — never a silent fall back to the whole account, which is a page
   * that answers a question nobody asked.
   */
  storeNotFound: boolean
  /** The selection's P&L, bucket by bucket: one store's rows, or the consolidated ones. */
  rows: PnLRow[]
  periods: Period[]
  /** The scoped lines per period of `periods`. Absent on built-up statements. */
  periodLines?: StatementLines[]
}

/**
 * One P&L row's per-bucket values, or `null` when the code has no row.
 *
 * Values keep the sign the rollup stored them with — a sales line is
 * non-negative already, but an expense or commission line (`6100`, `6200`,
 * `COM_UBER`, `COM_DD`) is stored NEGATIVE, and a caller reading one of those
 * for its own purpose (a magnitude, a positive commission dollar figure) is
 * the one who knows what transformation is correct for that purpose. Flipping
 * the sign here once, generically, would be a second guess at what every
 * caller wants; `channel-series.ts` flips a commission row's sign itself, and
 * asserts it, for exactly this reason.
 */
export function rowValues(rows: PnLRow[], code: string): number[] | null {
  const row = rows.find((r) => r.code === code)
  return row ? row.values : null
}

type RollupOk = Extract<AllStoresPnLResult, { combined: unknown }>
type RollupLines = RollupOk["combined"]

function linesFrom(k: RollupLines): StatementLines {
  const occupancy = k.rentValue
  // The sales cascade and the commission basis arrived after the rest of the
  // rollup's shape; a rollup without them (a hand-built fixture) reads as
  // "no discounts, nothing known about how commission was priced", never a
  // crash. Production rollups always carry them — the cache key moved with
  // the shape (`pnl3:` in pnl-actions).
  return {
    grossSales: k.grossSales,
    salesBeforeDiscounts: k.salesBeforeDiscounts ?? k.grossSales,
    discounts: -(k.discounts ?? 0),
    refunds: -(k.refunds ?? 0),
    taxCollected: k.taxCollected ?? 0,
    tillPaidOut: Math.abs(k.tillPaidOut ?? 0),
    tillPaidIn: k.tillPaidIn ?? 0,
    tips: k.tips ?? 0,
    cardFees: k.cardFees ?? 0,
    commissions: k.grossSales - k.netAfterCommissions,
    commission: k.commission ?? NO_COMMISSION,
    cogsValue: k.cogsValue,
    laborValue: k.laborValue,
    occupancy,
    // `Math.max(0, …)` and not `Math.abs` — a genuinely negative remainder
    // would be a fixed-cost row that does not belong under fixed costs, and
    // hiding its sign would hide that. Zero is the honest floor.
    otherOperating: Math.max(0, k.fixedCosts - k.laborValue - occupancy),
    bottomLine: k.bottomLine,
    marginPct: k.grossSales <= 0 ? null : k.marginPct,
    // The same guard the margin gets. These two came through unguarded, so a
    // negative-sales window carried a sign-flipped cost percentage onto the
    // statement even though the margin beside it had been withheld.
    cogsPct: k.grossSales <= 0 ? 0 : k.cogsPct,
    laborPct: k.grossSales <= 0 ? 0 : k.laborPct,
    laborMissingDays: k.laborMissingDays ?? 0,
    laborEstimatedDays: k.laborEstimatedDays ?? 0,
    cogsMissingDays: k.cogsMissingDays ?? 0,
    uncostedSales: k.uncostedSales ?? 0,
  }
}

function primeFor(lines: StatementLines): PrimeCost {
  return primeCost({
    grossSales: lines.grossSales,
    cogsValue: lines.cogsValue,
    laborValue: lines.laborValue,
  })
}

function storeStatement(s: RollupOk["perStore"][number]): StoreStatement {
  const lines = linesFrom(s)
  return {
    ...lines,
    storeId: s.storeId,
    storeName: s.storeName,
    fixedCostsConfigured: s.fixedCostsConfigured,
    prime: primeFor(lines),
    rows: s.rows,
    periodLines: (s.perPeriod ?? []).map(linesFrom),
  }
}

const NO_LINES: StatementLines = {
  grossSales: 0,
  salesBeforeDiscounts: 0,
  discounts: 0,
  refunds: 0,
  taxCollected: 0,
  commissions: 0,
  commission: NO_COMMISSION,
  cogsValue: 0,
  laborValue: 0,
  occupancy: 0,
  otherOperating: 0,
  bottomLine: 0,
  marginPct: null,
  cogsPct: 0,
  laborPct: 0,
  laborMissingDays: 0,
  laborEstimatedDays: 0,
  cogsMissingDays: 0,
  uncostedSales: 0,
}

/**
 * NOTE ON THE ACCOUNT, because its absence here is deliberate and every other
 * Counter loader takes one. `getAllStoresPnL` reads the account off the
 * SESSION and caches under it, so an `accountId` passed here was forwarded
 * nowhere and judged nothing — two callers could hand it two different
 * accounts and get the same answer. Task 1 kept it for symmetry with
 * `loadChannelMix` and `loadStripTargets`, which genuinely scope their own
 * queries by it; Task 3 found no use for it and removed it, because a
 * parameter that looks load-bearing and is not is worse than none. The
 * adapters still take an account — they need it for the loaders that DO use
 * it — they simply stop passing it here.
 */
interface StatementInput {
  range: DateRange
  /** `null` = every store on the account. */
  storeId: string | null
  /** Overrides the granularity the range implies. See `granularityFor`. */
  granularity?: Granularity
}

/**
 * ONE `getAllStoresPnL` call, reduced to the statement.
 *
 * Throws on the rollup's `{ error }` rather than returning an empty statement:
 * "P&L is restricted to owners" is a refusal the reader must SEE, and a
 * zeroed cascade would print it as a restaurant that took no money.
 */
export async function loadStatement(input: StatementInput): Promise<Statement> {
  const { range, storeId } = input
  const granularity = input.granularity ?? granularityFor(range)

  const bounds = toQueryBounds(range)
  // Weekly buckets are stated, Monday to Sunday, rather than left to
  // `buildPeriods`' Sunday default — the same weeks `loadWeekStatements` and
  // `trailingWeeks` use. Stated `periods` are part of the rollup's cache key,
  // so these never share an entry with a Sunday bucketing of the same span.
  const periods =
    granularity === "weekly"
      ? buildPeriods(bounds.startDate, bounds.endDate, "weekly", COUNTER_WEEK_STARTS_ON)
      : undefined
  const result = await getAllStoresPnL({ ...bounds, granularity, ...(periods ? { periods } : {}) })
  if ("error" in result) throw new Error(result.error)

  const days = dayCount(range)
  const selected = result.perStore.filter((s) => storeId === null || s.storeId === storeId)

  const allStores = result.perStore.map(storeStatement)

  if (storeId !== null && selected.length === 0) {
    return {
      ...NO_LINES,
      days,
      prime: primeFor(NO_LINES),
      perStore: [],
      allStores,
      storeNotFound: true,
      rows: [],
      periods: result.periods,
    }
  }

  const lines = storeId === null ? linesFrom(result.combined) : linesFrom(selected[0])

  return {
    ...lines,
    days,
    prime: primeFor(lines),
    // Filtered out of the list already built, rather than mapped a second
    // time: one `StoreStatement` per store, so a figure read off `perStore`
    // and the same figure read off `allStores` are the same object.
    perStore:
      storeId === null ? allStores : allStores.filter((p) => p.storeId === storeId),
    allStores,
    storeNotFound: false,
    rows: storeId === null ? result.consolidatedRows : selected[0].rows,
    periods: result.periods,
    periodLines: ((storeId === null ? result.perPeriod : selected[0].perPeriod) ?? []).map(linesFrom),
  }
}

/**
 * ONE rollup call for N contiguous windows, instead of one call per window.
 *
 * ## What this replaces
 *
 * `getPnlSectionPromises` built the eight-week table by calling
 * `loadStatement` once per week — eight rollups, each five Prisma queries.
 * Its comment explained why it could not be one call: the rollup's weekly
 * buckets start on SUNDAY while `trailingWeeks` runs Monday to Sunday, so a
 * bucketed read would label a row with one week and fill it with another.
 *
 * That was true of `buildPeriods`, not of the rollup. `getAllStoresPnL` now
 * takes explicit `periods`, so the caller states the Monday boundaries and
 * nothing infers them — and the objection disappears rather than being worked
 * around.
 *
 * ## Why the figures cannot drift from `loadStatement`'s
 *
 * Each window's lines come from `result.perPeriod[i]`, which the rollup builds
 * by INDEXING the same per-period arrays it sums into `combined`. So a week
 * here and the same week asked for on its own are the same arithmetic on the
 * same rows, not two derivations that happen to agree. `linesFrom` is shared,
 * so even the shaping is one function.
 *
 * `perStore` is deliberately EMPTY on these statements. The eight-week table
 * reads only the headline columns, and a per-store split per week would mean
 * carrying N x stores line sets to render nothing — the one thing this change
 * exists to stop.
 */
export async function loadWeekStatements(
  windows: WeekWindow[],
  storeId: string | null,
): Promise<Statement[]> {
  if (windows.length === 0) return []

  const result = await getAllStoresPnL({
    startDate: toQueryBounds({ start: windows[0].start, end: windows[0].end }).startDate,
    endDate: toQueryBounds({
      start: windows[windows.length - 1].start,
      end: windows[windows.length - 1].end,
    }).endDate,
    // Ignored for bucketing when `periods` is given; still part of the shape
    // the rollup caches under.
    granularity: "weekly",
    periods: windows.map((w) => ({
      label: w.start.toISOString().slice(0, 10),
      startDate: toQueryBounds({ start: w.start, end: w.end }).startDate,
      endDate: toQueryBounds({ start: w.start, end: w.end }).endDate,
      days: w.days,
      isPartial: w.partial,
    })),
  })
  if ("error" in result) throw new Error(result.error)

  const allStores = result.perStore.map(storeStatement)
  const scoped =
    storeId === null ? null : result.perStore.find((p) => p.storeId === storeId)

  return windows.map((w, i) => {
    /*
     * THE SELECTED STORE's period, not the account's.
     *
     * `result.perPeriod` is the account-wide answer whatever `storeId` says —
     * `getAllStoresPnL` takes no store and scopes by filtering `perStore`, and
     * there is no filter that reaches inside a period. This read it anyway and
     * only ever used `scoped` as a null check, so `/dashboard/pnl` with one
     * store selected drew a correct cascade above an eight-week table summing
     * all three, roughly triple, and fed the same figures to the headline's
     * prime-cost trail. The rollup now publishes `perStore[].perPeriod` by the
     * identical indexing route, so there is one right thing to read.
     */
    const k = (scoped ? scoped.perPeriod : result.perPeriod)[i] ?? null
    /*
     * A selected store that the rollup has no row for is the same
     * `storeNotFound` case `loadStatement` reports, and for the same reason:
     * silently widening to the account would answer a question nobody asked.
     */
    if (storeId !== null && !scoped) {
      return {
        ...NO_LINES,
        days: w.days,
        prime: primeFor(NO_LINES),
        perStore: [],
        allStores,
        storeNotFound: true,
        rows: [],
        periods: result.periods,
      }
    }
    /*
     * A window the rollup published no period for is zeroed, not crashed on.
     * The rollup echoes the `periods` it was handed, so the lengths agree in
     * production; this is here because the alternative is a `TypeError` inside
     * `linesFrom` that takes out the whole section, and an absent window is
     * already a reading every caller knows how to render.
     */
    const lines = k === null ? NO_LINES : linesFrom(k)
    return {
      ...lines,
      days: w.days,
      prime: primeFor(lines),
      // This window only. `allStores` is each store over every window at once.
      perStore: result.perStore.flatMap((p, s) => {
        if (scoped && p.storeId !== storeId) return []
        const own = p.perPeriod?.[i]
        const ownLines = own ? linesFrom(own) : NO_LINES
        return [{ ...allStores[s], ...ownLines, prime: primeFor(ownLines), rows: [], periodLines: undefined }]
      }),
      allStores,
      storeNotFound: false,
      rows: [],
      periods: result.periods,
    }
  })
}

/** Several statements' lines as one: money and days add up, shares are worked out again. */
function addLines(parts: StatementLines[]): StatementLines {
  const total = (pick: (s: StatementLines) => number) =>
    parts.reduce((acc, p) => acc + pick(p), 0)

  const grossSales = total((p) => p.grossSales)
  const cogsValue = total((p) => p.cogsValue)
  const laborValue = total((p) => p.laborValue)
  return {
    grossSales,
    salesBeforeDiscounts: total((p) => p.salesBeforeDiscounts),
    discounts: total((p) => p.discounts),
    refunds: total((p) => p.refunds),
    taxCollected: total((p) => p.taxCollected),
    tillPaidOut: total((p) => p.tillPaidOut ?? 0),
    tillPaidIn: total((p) => p.tillPaidIn ?? 0),
    tips: total((p) => p.tips ?? 0),
    cardFees: total((p) => p.cardFees ?? 0),
    commissions: total((p) => p.commissions),
    commission: addCommission(parts.map((p) => p.commission)),
    cogsValue,
    laborValue,
    occupancy: total((p) => p.occupancy),
    otherOperating: total((p) => p.otherOperating),
    bottomLine: total((p) => p.bottomLine),
    // Null with no sales, never 0 — the rule `linesFrom` applies, applied to a
    // figure `linesFrom` never saw.
    marginPct: grossSales <= 0 ? null : total((p) => p.bottomLine) / grossSales,
    cogsPct: grossSales <= 0 ? 0 : cogsValue / grossSales,
    laborPct: grossSales <= 0 ? 0 : laborValue / grossSales,
    laborMissingDays: total((p) => p.laborMissingDays),
    laborEstimatedDays: total((p) => p.laborEstimatedDays),
    cogsMissingDays: total((p) => p.cogsMissingDays),
    uncostedSales: total((p) => p.uncostedSales),
  }
}

/** Each store's own lines, added up over all the windows. */
function perStoreOf(parts: Statement[]): StoreStatement[] {
  const byStore = new Map<string, StoreStatement[]>()
  for (const s of parts.flatMap((p) => p.perStore)) {
    byStore.set(s.storeId, [...(byStore.get(s.storeId) ?? []), s])
  }
  return [...byStore.values()].map((all) => {
    const lines = addLines(all)
    return { ...all[0], ...lines, prime: primeFor(lines) }
  })
}

/**
 * What the selected range is measured AGAINST, loaded as the windows the
 * comparison actually names.
 *
 * `prev` and `year` are one window and load exactly as before. `weekday` is
 * FOUR, and that is the whole reason this function exists: every caller used
 * to load `comparisonRange(r, "weekday")` — the contiguous HULL of those four
 * — as a single window, and `comparisonContext` then divided its money by
 * four. The hull is `span + 21` days, so the divisor is only right at span 7:
 *
 *     span 1  →  22 days / 4  =  5.5 days read against 1
 *     span 3  →  24 days / 4  =  6   days read against 3
 *     span 7  →  28 days / 4  =  7   days read against 7   ✓
 *
 * `yesterday` is the default range, so picking "4 same weekdays" on the view
 * an owner opens by default compared one day's trade against five and a half
 * days of it and printed the shortfall as a collapse.
 *
 * The lines below are the SUM of the four occurrences, not their mean, because
 * `ComparisonContext.divisor` is what divides — one place, so no caller can
 * apply it twice or forget it. The percentages are recomputed from the summed
 * dollars rather than averaged, for the usual reason: a mean of four ratios is
 * not the ratio of the four totals.
 *
 * `rows` is empty on a multi-window comparison. There is no honest per-bucket
 * series for four disjoint windows drawn under one contiguous range, and
 * `buildSalesChart` already withholds its dashed reference when the two
 * series' lengths disagree — which, for every weekday hull, they already did.
 */
export async function loadComparisonStatement(input: {
  range: DateRange
  mode: ComparisonId
  storeId: string | null
  /** The SELECTED range's granularity — see `granularityFor`. */
  granularity?: Granularity
}): Promise<Statement | null> {
  const { range, mode, storeId, granularity } = input
  const windows = comparisonWindows(range, mode)
  if (windows === null || windows.length === 0) return null

  // One window is the ordinary case and stays the ordinary load, rows and all.
  if (windows.length === 1) {
    return loadStatement({ range: windows[0], storeId, granularity })
  }

  const parts = await loadWeekStatements(
    windows.map((w) => ({ ...w, days: dayCount(w), partial: false })),
    storeId,
  )
  if (parts.length === 0) return null
  if (parts[0].storeNotFound) return parts[0]

  const lines = addLines(parts)

  return {
    ...lines,
    days: parts.reduce((n, p) => n + p.days, 0),
    prime: primeFor(lines),
    // Each store's four windows added up, so a store card is set against its own (#483).
    perStore: perStoreOf(parts),
    allStores: parts[0].allStores,
    storeNotFound: false,
    rows: [],
    periods: parts[0].periods,
  }
}
