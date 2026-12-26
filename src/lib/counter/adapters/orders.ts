import { loadOrdersCut, type OrdersCut } from "@/lib/counter/adapters/elapsed-compare"
import {
  AFTER_APP_FEES,
  AVERAGE_ORDER,
  LEFT_AFTER,
  SALES_BEFORE_REFUNDS,
  buildOrderPlain,
  buildOrdersPlain,
  otterWord,
  type OrderPlain,
  type OrdersPlain,
} from "@/lib/counter/orders-plain"
import { getOrderDetailWithStoreId, getOrdersList, type OrderDetail, type OrderListResponse } from "@/app/actions/order-actions"
import { getHourlyPatternsForRange } from "@/app/actions/hourly-orders-actions"
import { batchRecipeCosts } from "@/lib/recipe-cost-batch"
import { prisma } from "@/lib/prisma"
import type { Prisma } from "@/generated/prisma/client"
import type { HourlyOrderPoint, OrderPatternsHourlyComparison } from "@/types/analytics"
import { lineSku, resolveLineCosts, type LineCost } from "@/lib/counter/order-costs"
import { packToppingMultiplier } from "@/lib/pack-toppings"
import { CHANNEL_FOR_PLATFORM } from "@/lib/counter/channel-mix"
import {
  CHANNELS,
  channelById,
  markVarFor,
  PLATFORM_LABEL as PLATFORM_LABEL_MAP,
  type Channel,
  type ChannelId,
} from "@/lib/counter/channels"
import { ticketOf } from "@/lib/counter/order-signs"
import { orderFee, type OrderFee, type StoreCommissionRates } from "@/lib/counter/commission-core"
import { getAccountStoreRows } from "@/lib/account-stores"
import { APP_FEES, FOOD_COST } from "@/lib/counter/words"
import { count, money, pct, plural } from "@/lib/counter/format"
import {
  comparisonContext,
  comparisonPhrase,
  TODAY_WAITS,
  type ComparisonContext,
} from "@/lib/counter/comparison"
import {
  comparisonWindows,
  dayCount,
  isoDay,
  type ComparisonId,
  type DateRange,
} from "@/lib/counter/date-range"
import type { ChartSpec } from "@/lib/counter/chart-geometry"
import {
  awaitSections,
  classify,
  guardSection,
  type StreamedSections,
} from "@/lib/counter/adapters/types"
import {
  dataOf,
  empty,
  mapReady,
  mapReadyTo,
  ready,
  type SectionData,
} from "@/lib/counter/section-data"
import type { StripCell } from "@/lib/counter/adapters/pnl"
import type { FilterToggle, KvRow, MathRow, QueueItem } from "@/components/counter"

/**
 * The Orders pages' data, classified — the LIST and ONE ORDER, in one file.
 *
 * They are one adapter because they are one subject seen at two zoom levels,
 * and every figure the detail page prints has to be the same figure the row
 * above it printed. A reader who presses a row whose Net column says $23.14
 * and lands on a page whose "You keep" says $24.02 has learned that neither
 * number can be trusted; that is note 60 at the grain of a single order.
 * `ticketOf`, `feeFigure` and `orderMoney` are what stop the two surfaces from
 * answering the same question twice.
 *
 * ## The four rules the tests pin, and why each exists
 *
 * 1. **The items table's total row is the sum of the rows drawn above it.**
 *    `buildOrderItems` is not given a route to `OtterOrder.total` for that
 *    figure — the column carries tax and can simply disagree with the lines,
 *    and a total that disagrees with its own column is the defect the whole
 *    cascade discipline exists to prevent. `tests/lib/counter/adapters/
 *    orders.test.ts` feeds it an order whose column is a cent out.
 * 2. **No margin is printed when `keep` is zero.** `(keep − cost) / keep` on a
 *    comped line divides by zero. `Infinity%` on a table cell is a figure a
 *    reader would act on; an em dash is the truth.
 * 3. **Tax is stated, never subtracted.** It appears only in `OrderKeep.note`.
 *    The prototype's own comment at line 6600 records this bug being repaired
 *    once already: tax was drawn as a `<span class="op">` subtraction and then
 *    not applied, so the net underneath it was the ticket less commission
 *    alone. `MathLines` refuses to render an unapplied row for the same
 *    reason, so the rule is enforced twice.
 * 4. **`needsYou` is EMPTY when every line is costed.** Not a queue of length
 *    zero — `Section` renders an empty section as an empty section, and a
 *    "Needs you" heading over nothing is a page telling a reader to look.
 *
 * ## Ruling O-R1 — the fifth strip cell keeps its slot and gets an honest name
 *
 * The prototype's fifth cell is "Unsynced to POS": orders the POS never
 * matched. This schema tracks a different thing under the same shape —
 * `detailsFetchedAt IS NULL`, orders whose line detail we have not drained
 * from Otter (`OrderListResponse.undrainedCount`). The figure is real, it
 * answers the same reader's question ("is anything missing?"), and it is zero
 * on a healthy day exactly as the prototype's is. It ships in that slot as
 * **"Details not drained"**. Dropping it would leave a four-cell strip and a
 * landmark absence for data we do have.
 *
 * ## Ruling O-R2 — no strip cell on either page carries a `reference`
 *
 * Nothing in this schema publishes a per-order target, a fee ceiling or a
 * ticket floor. Following the Overview's own precedent (Scan-R1), every figure
 * here ships bare: no bullet, no band, no sparkline. A `reference` built from
 * a constant in this file would judge the owner's business against a number
 * nobody set.
 *
 * ## The nullable `skuId`, which is this file's one real wiring problem
 *
 * `OtterItemMapping.skuId` is NULLABLE — the schema's own comment says
 * "Legacy rows may leave this null", and the table's uniqueness is on
 * `(storeId, otterItemName)`, not on the sku. So an item line's recipe is
 * found by sku when the mapping has one and by NAME when it does not.
 * `OtterSubItemMapping.skuId` is non-null and is its own `@@unique` key, so a
 * modifier needs no fallback. `buildRecipeBySku` is where that decision lives,
 * it is pure, and it is tested — because the failure mode is silent: a legacy
 * mapping missed reads as "this item has no recipe", which understates food
 * cost and OVERSTATES the contribution on every order carrying it.
 */

/* ── The shapes the pages' primitives render ──────────────────────────── */

/**
 * One strip cell. Deliberately the P&L's alias rather than a second
 * declaration: three adapters now hand `Figure` its props, and a second
 * `type StripCell = FigureProps` is a second thing to keep in step.
 */
export type { StripCell }

/** One row of the orders table — `ORDERS.map(...)` at prototype line 4844. */
export interface OrdersRow {
  key: string
  /** A route this app serves. */
  href: string
  /** `#4821` — the platform's own display id, falling back to Otter's. */
  id: string
  /** `9:32pm`, on the STORE's clock. See `clockTime`. */
  time: string
  /** `tint` is the chip's `--pc`, i.e. the full `var(--ch-dd)` the prototype writes. */
  channel: { label: string; tint: string }
  items: string
  /**
   * `subtotal + discount` (the column is negative), which is what
   * `OrderListTotals.netSales` sums. See `src/lib/counter/order-signs.ts`.
   *
   * The column is headed "Ticket" and the strip cell above it is headed "Net
   * sales" — the prototype's own two names for the same arithmetic. They are
   * the same number: Σ of this column over the matched range IS that cell.
   */
  ticket: string
  /** An em dash when the channel took nothing — never `$0.00`. */
  fees: string
  /**
   * Whether the fee on this row is KNOWN, which is not the same as being zero:
   * recorded by the marketplace, or estimated at the store's own rate ("est.").
   *
   * An in-house order has no marketplace fee and `fees` is an em dash: true.
   * A DoorDash order whose `commission` never synced also shows an em dash,
   * and that one is false — `adjusted_commission`'s coverage is erratic (0 of
   * 6,307 marketplace orders in Aug 2026 against 5,908 of 6,094 in Jan).
   *
   * The two look identical in a right-aligned money column, so a surface that
   * writes WORDS beside the figure has to be able to tell them apart. The
   * phone said "no fees" under six Uber Eats and DoorDash rows, which is a
   * claim, not a blank — and unlike the desk, the phone's two-cell strip
   * carries no "not recorded for this range" to qualify it.
   */
  feesRecorded: boolean
  /** Ticket less `fees`. What this order left behind before food; an em dash when the fee is not known. */
  net: string
}

export interface OrdersList {
  toggles: FilterToggle[]
  search: string
  /** The prototype's `8 of 187` — shown of matched. */
  count: string
  rows: OrdersRow[]
  /**
   * NOT ONE ORDER in the whole matched range carries a marketplace fee, and
   * there were marketplace sales to carry one.
   *
   * The same condition the strip states as "not recorded for this range" — the
   * list is built from the same `getOrdersList` response, so the two cannot
   * disagree about it. It exists because the table was drawing that fact once
   * per ROW: `adjusted_commission`'s coverage was 0 of 6,360 marketplace
   * orders in August 2026, so two rows in three printed the words "not
   * recorded" in `--warn`, and the loudest thing on a page about orders was
   * the absence of a number. A marker that is true of every row separates no
   * rows; said once at the head of the column, it is information.
   *
   * False on a PARTLY covered range, where the per-row marker earns its place
   * again: there, some rows have a fee and some do not, and which is which is
   * the reader's question.
   */
  feesUnrecorded: boolean
  /** `OrderListResponse.nextCursor`, so a page can ask for the next screenful. */
  nextCursor: string | null
}

/**
 * `sec('Orders by hour', …)` at prototype line 4870.
 *
 * A wrapper rather than the bare `ChartSpec` the brief names, because the
 * section's META is derived from the data too — the prototype's `band = the
 * last four ` + `CD.dowName()` + `s` — and `ChartSpec` has nowhere to carry it
 * but `bandLabel`, which belongs to a band. A page composing that string would
 * be a page deciding which weekday the baseline is made of.
 */
export interface OrdersByHour {
  meta: string
  /** The bars' own hours, for opening one of them. */
  hours: Array<{ hour: number; orders: number }>
  chart: ChartSpec
}

interface OrdersSectionsInput {
  range: DateRange
  /** `null` = every store on the account. */
  storeId: string | null
  /**
   * The channel toggles that are pressed. EMPTY (or absent) is every channel,
   * which is what a reader who has pressed Clear is asking for — never "no
   * channel matches".
   *
   * Channels, not raw slugs: `css-pos` and `bnm-web` are both `house`, so
   * "In-house" is not a slug. `platformsForChannels` does the expansion, and
   * `getOrdersList` takes the set through its `platforms` filter.
   */
  channels?: ChannelId[]
  search?: string
  /** `"none"` prints no change on the strip rather than a row of em-dashes it calls a comparison. */
  comparisonId?: ComparisonId
  accountId: string
  /** The clock, for "is the last day over?". Now, when absent. */
  now?: Date
  limit?: number
  cursor?: string | null
}

export interface OrdersSections {
  /** The page made plain: the sentence, the count against the comparison, the latest orders. */
  plain: SectionData<OrdersPlain>
  /** `strip([...])` line 4854. Five cells, none of them judged — ruling O-R2. */
  strip: SectionData<StripCell[]>
  /** The filter bar and the table, one section: the count is the table's own. */
  list: SectionData<OrdersList>
  /** `sec('Orders by hour', …)` line 4870. */
  byHour: SectionData<OrdersByHour>
}

/**
 * One `OtterOrderItem` or `OtterOrderSubItem`, flattened in render order.
 *
 * `LineCostInput.lines` plus the sku, which `LineCost` does not carry back out
 * — and the "Needs you" queue is keyed on the sku, so the flattened array is
 * kept beside the costed one rather than reconstructed from it.
 */
/** Narrow a nullable SKU for a Prisma `in:` list — NULL is not a SKU to query. */
const isSku = (s: string | null): s is string => s !== null

export interface OrderLine {
  key: string
  name: string
  modifier: boolean
  /** NULL for a POS "Open item" line — a typed price with no catalogue entry. */
  skuId: string | null
  quantity: number
  /**
   * Recipe uses when they differ from `quantity`: an add-on is rung per one of
   * its item, so two of the item is two uses, and a pack topping is one per slider.
   */
  uses?: number
  price: number
}

/** One row of the Items table — prototype line 6582. */
export interface OrderItemRow {
  key: string
  name: string
  /** A sub-item. The prototype indents it and drops the `<b>`. */
  modifier: boolean
  qty: string
  /**
   * What the customer was charged for this line — `LineCost.charged`, the
   * channel's own price less this line's share of any order-level discount.
   * NOT the menu price: on two orders in three the line carries the
   * pre-discount figure, and a column of those sums to more than the ticket.
   */
  price: string
  /** `charged × (1 − commission rate)`. */
  keep: string
  /** `not costed` when no recipe stands behind this line. */
  cost: string
  /** Em dash when `keep` is zero, or when the line has no cost — rule 2. */
  margin: string
  /** The cost cell reads as a warning rather than a figure. */
  uncosted: boolean
}

/**
 * A row drawn BELOW the Total, chaining it to the order's own ticket.
 *
 * The Total is the sum of the lines above it and nothing is allowed to change
 * that (rule 1, prototype note 39). But the lines do not always reach the
 * ticket — 60 of the 500 most recently drained orders fall short, by a median
 * $3.59 and up to $40.47 — and a table whose bottom line is $32.19 under a
 * strip that says $35.19 has told a reader two things and reconciled neither.
 *
 * So the shortfall is drawn as a term, and the ticket beneath it as the sum:
 * every row here IS summed into the figure below it, which is the same rule
 * `MathLines` enforces on the panel beside this table. Nothing is stated and
 * left unapplied.
 */
export interface OrderReconcileRow {
  key: string
  label: string
  /** The price column's figure, already signed and formatted. */
  price: string
  /** The after-commission column's figure. */
  keep: string
  /** The closing row — the order's own ticket and net, drawn like the Total. */
  strong: boolean
}

export interface OrderItems {
  meta: string
  rows: OrderItemRow[]
  /** The sum of `rows`. Never `OtterOrder.total` — rule 1. */
  total: OrderItemRow
  /**
   * The chain from that sum to the order's ticket. EMPTY when the lines
   * already reach it, which is 88% of drained orders.
   */
  reconcile: OrderReconcileRow[]
}

export interface OrderKeep {
  rows: MathRow[]
  /** The tax sentence, the tip sentence and the uncosted warning, already assembled. */
  note: string
}

interface OrderSectionsInput {
  orderId: string
  /**
   * The account the reader is on. `batchRecipeCosts` is scoped by it and
   * cannot fetch a session itself; the same reason `PnlSectionsInput` takes
   * one. Importing `@/lib/auth` pulls `@/lib/prisma` in at MODULE LOAD.
   */
  accountId: string
  /** Today, for the "sells N times a period" figure. Injected so a test can fix it. */
  today?: Date
}

export interface OrderSections {
  /** One order made plain: what the guest paid and what is left after fees and food. */
  plain: SectionData<OrderPlain>
  /** Line 6574. Five cells, none of them judged — ruling O-R2. */
  strip: SectionData<StripCell[]>
  /** `sec('Items', …)` line 6580 — the lines table with its total row. */
  items: SectionData<OrderItems>
  /** `sec('What you keep', …)` line 6593 — the MathLines panel and its prose. */
  keep: SectionData<OrderKeep>
  /** `sec('Timeline', 'from the POS', kv(…))` line 6608. */
  timeline: SectionData<KvRow[]>
  /** `sec('Platform', …, kv(…))` line 6610. */
  platform: SectionData<KvRow[]>
  /** `sec('Needs you', …, queue(…))` line 6613. Empty when nothing needs anyone. */
  needsYou: SectionData<QueueItem[]>
  /** The masthead's `title` and `sub` — line 6570. */
  head: SectionData<{ title: string; sub: string }>
}

/* ── Constants and small readings ─────────────────────────────────────── */

const DASH = "—"

/** How far back "sells N times a period" looks, in days. */
const CARRIED_LOOKBACK_DAYS = 28

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]

/** Written out, because "the last four Thus" is not a sentence. */
const WEEKDAYS = [
  "Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday",
]

/**
 * Raw Otter slug → the words on its row chip.
 *
 * NOT `Channel.name`, and the difference matters for exactly one channel:
 * `CHANNEL_FOR_PLATFORM` maps BOTH `css-pos` and `bnm-web` onto `house`. A row
 * says which one took the money — the register, or the restaurant's own web
 * ordering — because that is the thing a reader looking at ONE order wants to
 * know, while both still carry the house tint, since they are one channel on
 * every chart.
 *
 * The FILTER toggles are the other decision and they are per channel, not per
 * slug (`buildToggles`): "In-house" means both slugs, which is why
 * `getOrdersList` had to grow a `platforms` set to say it.
 */
// Moved to `@/lib/counter/channels` — the PURE half of the channel vocabulary
// — once an answer's chart axis became the second reader of it. Re-bound here
// so the call sites below read exactly as they did.
const PLATFORM_LABEL = PLATFORM_LABEL_MAP

/** The Counter channel a raw platform slug belongs to, or none. */
function channelOf(platform: string): Channel | null {
  const id: ChannelId | undefined = CHANNEL_FOR_PLATFORM[platform]
  return id ? channelById(id) : null
}

/**
 * `FilterToggle.tint` is a BARE custom-property name (`--ch-dd`); `Channel.markVar`
 * is the `var(...)` form the prototype writes into a chip's `--pc`. `Filters`
 * wraps its own, so handing it `var(--ch-dd)` would emit `var(var(--ch-dd))`.
 * One unwrapping, here, rather than a second constant per channel.
 */
function tintName(id: ChannelId): string {
  return markVarFor(id).slice("var(".length, -1)
}

/**
 * `9:32pm`, read off the STORE's clock.
 *
 * `referenceTimeLocal` is Otter's `reference_time_local_without_tz`: the
 * store's own wall clock ENCODED as a UTC instant, exactly as `HarriShift`
 * does it. `getUTCHours()` therefore yields the posted clock hour with no
 * timezone maths, and `getHours()` would yield the hour wherever the server
 * happens to be running — which is the defect four monitoring components on
 * this project still carry under a "PT" masthead.
 */
function clockTime(d: Date): string {
  const h = d.getUTCHours()
  const m = d.getUTCMinutes().toString().padStart(2, "0")
  return `${((h + 11) % 12) + 1}:${m}${h < 12 ? "am" : "pm"}`
}

/**
 * The same clock reading, with the DAY in front of it when the range covers
 * more than one.
 *
 * The table's only time column printed `12:58am` and nothing else. At the
 * default one-day range that is right — every row is the same day and a
 * repeated date is a column of noise. At seven days it put 2,093 rows across
 * seven dates under one unlabelled clock, and because the list is newest-first
 * by instant, the rows read `10:34am · 12:58am · 11:59pm` down the screen:
 * three consecutive rows, three different days, and nothing on screen saying
 * so. A reader can only conclude the sort is broken. It is not; the date was
 * simply missing.
 *
 * `Sep 1` rather than a weekday: the range is already named in the sub-line by
 * its ends ("Aug 27 – Sep 2"), and a date is what places a row inside it.
 */
function stampTime(d: Date, withDay: boolean): string {
  if (!withDay) return clockTime(d)
  // `getUTC*` for the same reason `clockTime` uses it — see there. The day and
  // the hour have to be read off the SAME clock, or an order at 12:58am gets
  // yesterday's date beside this morning's hour.
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()} · ${clockTime(d)}`
}

/** `Aug 21`, on the same clock and for the same reason. */
function clockDate(d: Date): string {
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`
}

/** `Aug 21, 9:32pm`. */
function clockStamp(d: Date): string {
  return `${clockDate(d)}, ${clockTime(d)}`
}

/**
 * `syncedAt` and `detailsFetchedAt` are REAL instants — `@default(now())` and
 * `@updatedAt` — not the wall-clock trick `referenceTimeLocal` uses. Printing
 * them on the store's clock would be a lie about a timestamp, and printing
 * them in server-local time would be a lie about a timezone, so they are
 * printed in UTC and SAY so. Nothing in this schema publishes a store's IANA
 * zone (`User.timezone` is a person's, not a store's).
 */
function instantStamp(d: Date): string {
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}, ${clockTime(d)} UTC`
}

/**
 * A fee cell: the figure when a channel took a share, an em dash when it did
 * not.
 *
 * `$0.00` of commission is the same lie `channel-mix.ts` refuses to tell about
 * Grubhub — the claim that a marketplace worked for free. An in-house order
 * has no marketplace at all, so there is nothing to state.
 */
function feeFigure(fee: OrderFee, opts: { cents?: boolean } = {}): string {
  const text = money(fee.amount !== null && fee.amount > 0 ? fee.amount : null, opts)
  return fee.kind === "estimated" && fee.amount > 0 ? `est. ${text}` : text
}

/** A margin, or an em dash where the division has no reading — rule 2. */
/**
 * `keep <= 0`, not `keep === 0`.
 *
 * Zero is the comped line, and it is the case the rule was written for. But a
 * NEGATIVE keep is reachable too: a partially-drained order whose recorded
 * commission exceeds the ticket implies a rate above 1, and `(keep − cost) /
 * keep` then divides by a negative and returns a finite, flattering figure —
 * `marginFigure(-1, 3)` gave **400.0%**. A number that plausible is worse on a
 * page than `Infinity%`, because nothing about it looks wrong.
 */
function marginFigure(keep: number | null, cost: number | null): string {
  if (cost === null || keep === null || keep <= 0) return DASH
  return pct(((keep - cost) / keep) * 100, { scaled: true })
}

/* ── The orders list ──────────────────────────────────────────────────── */

/**
 * Five cells, in the prototype's order, and not one of them judged.
 *
 * Every figure comes off `OrderListResponse.totals` and `totalCount`, which
 * cover the WHOLE matched range. `rows` is one screenful — `getOrdersList`
 * caps its `findMany` at `limit` — so a strip that summed `rows` would report
 * the page as if it were the range, and would get quieter the further a reader
 * scrolled. The action grew its own aggregate for exactly this.
 */
/** The range made plain, from the same totals and comparison the strip reads. */
function buildOrdersPlainFrom(
  now: OrderListResponse,
  then: OrderListResponse | null,
  cmp: ComparisonContext,
  rows: OrdersRow[],
): OrdersPlain {
  const priced = now.totals.thirdPartyWithFees + now.totals.thirdPartyEstimatedCount
  // A prior range with no orders is no baseline: say nothing rather than "level".
  // `totals.orders`, not `totalCount`: cancelled orders are rows in the list
  // but not orders anyone paid for, and the net sales beside them leave them out.
  const vs = cmp.on && then !== null && then.totals.orders > 0 ? comparisonPhrase(now.totals.orders, cmp, then.totals.orders) : null
  return buildOrdersPlain({
    orders: now.totals.orders,
    netSales: now.totals.netSales,
    ticket: now.totals.orders > 0 ? now.totals.netSales / now.totals.orders : null,
    fees: now.totals.commission,
    thirdPartyCount: now.totals.thirdPartyCount,
    thirdPartyNetSales: now.totals.thirdPartyNetSales,
    estimatedPct: priced > 0 ? Math.round((now.totals.thirdPartyEstimatedCount / priced) * 100) : 0,
    unpriced: now.totals.thirdPartyUnknownCount,
    undrained: now.undrainedCount,
    vs: vs ? { text: vs.text, tone: vs.tone ?? "is-up" } : null,
    latest: rows,
  })
}

export function buildOrdersStrip(
  now: OrderListResponse,
  then: OrderListResponse | null,
  cmp: ComparisonContext,
): StripCell[] {
  // Not-cancelled orders, the population `netSales` is summed over — see
  // `OrderListTotals.orders`. `totalCount` is the list's row count.
  const ticket = now.totals.orders > 0 ? now.totals.netSales / now.totals.orders : null
  const thenTicket =
    then && then.totals.orders > 0 ? then.totals.netSales / then.totals.orders : null

  const waits = cmp.partDay ? { text: cmp.partDay.waits, tone: "is-flat" as const } : null
  const orders = waits ?? comparisonPhrase(now.totals.orders, cmp, then?.totals.orders ?? null)
  const net = waits ?? comparisonPhrase(now.totals.netSales, cmp, then?.totals.netSales ?? null)
  const avg = waits ?? comparisonPhrase(ticket ?? 0, cmp, thenTicket)

  /*
   * The fee cell reads the ONE commission rule, the same the P&L's commission
   * lines use (`@/lib/counter/commission-core`): the fee Otter recorded where
   * there is one, and the store's own rate for the platform and fulfilment
   * mode × the after-discount ticket where there is not.
   *
   * It used to print the recorded sum alone and HIDE it below 95% coverage,
   * because recorded coverage is erratic (counted 2026-08-26: Jan 96.9%,
   * Apr 43.7%, May 0%) while the P&L charged a flat rate on gross — two
   * figures for one day, and an em-dash most months. Now both read the same
   * total, and the cell says how much of it is estimated rather than hiding
   * it. `null` only when not one marketplace order could be priced.
   */
  const fees = now.totals.commission
  const feeShare =
    fees !== null && now.totals.thirdPartyNetSales > 0
      ? (fees / now.totals.thirdPartyNetSales) * 100
      : null
  const priced = now.totals.thirdPartyWithFees + now.totals.thirdPartyEstimatedCount
  const estPct = priced > 0 ? Math.round((now.totals.thirdPartyEstimatedCount / priced) * 100) : 0
  const feeDelta =
    now.totals.thirdPartyCount === 0
      ? "no app sales"
      : fees === null
        ? "no fees in and no rate on file"
        : [
            feeShare === null ? null : `${pct(feeShare, { scaled: true })} of app sales`,
            estPct > 0 ? `estimated for ${estPct}% of orders` : null,
            now.totals.thirdPartyUnknownCount > 0
              ? `${count(now.totals.thirdPartyUnknownCount)} with no fee on file`
              : null,
          ]
            .filter(Boolean)
            .join(" · ")

  return [
    { label: "Orders", value: count(now.totals.orders), delta: orders.text, deltaTone: orders.tone },
    { label: SALES_BEFORE_REFUNDS, value: money(now.totals.netSales), delta: net.text, deltaTone: net.tone },
    {
      label: AVERAGE_ORDER,
      // `money(null)` is an em dash. A range with no orders has no average
      // ticket; `$0.00` would be the claim that every order on it was free.
      value: money(ticket, { cents: true }),
      delta: ticket === null ? "no orders in this range" : avg.text,
      deltaTone: ticket === null ? "is-flat" : avg.tone,
    },
    {
      label: APP_FEES,
      // `money(null)` is an em dash — nothing could be priced.
      value: money(fees),
      // The prototype puts this in `c[2]` (`.d`), not in `c[4]` (`.band`) —
      // see the report. Money leaving is `is-down` whichever way it moved.
      delta: feeDelta,
      deltaTone: fees !== null && feeShare !== null ? "is-down" : "is-flat",
    },
    {
      label: "Missing their items",
      value: count(now.undrainedCount),
      delta: now.undrainedCount === 0 ? "every order has its items" : `${plural(now.undrainedCount, "order")} still loading`,
      deltaTone: now.undrainedCount === 0 ? "is-flat" : "is-down",
    },
  ]
}

/**
 * One toggle per CHANNEL — the prototype's four at line 4859.
 *
 * Not one per raw slug on file. `css-pos` and `bnm-web` are both the `house`
 * channel, so "In-house" — the first toggle the prototype draws — cannot be
 * said with a slug at all; a reader pressing it means both. The toggles are
 * therefore the four `CHANNELS`, always all four, and `platformsForChannels`
 * expands what is pressed back into the slugs the query needs.
 *
 * The cost of the change, stated: an account that has never taken a Grubhub
 * order is still offered the Grubhub toggle, and orders on a slug with no
 * Counter channel (`chownow`, and whatever Otter adds next) can no longer be
 * filtered TO — they are simply included whenever no toggle narrows the list.
 * `channel-mix.ts` refuses those slugs a CVD-safe band on purpose, and a fifth
 * toggle here would be a fifth landmark the prototype does not have.
 */
function buildToggles(selected: ChannelId[]): FilterToggle[] {
  return CHANNELS.map((c) => ({
    id: c.id,
    label: c.name,
    tint: tintName(c.id),
    pressed: selected.includes(c.id),
  }))
}

/**
 * The raw Otter slugs behind a set of channels, in `CHANNEL_FOR_PLATFORM`'s
 * own order — `["house"]` is BOTH `css-pos` and `bnm-web`.
 *
 * An empty selection expands to an empty array, which `getOrdersList` reads as
 * "no platform filter" rather than "match nothing". That asymmetry is the
 * whole point: deselecting every toggle shows everything.
 */
export function platformsForChannels(ids: ChannelId[]): string[] {
  return Object.entries(CHANNEL_FOR_PLATFORM)
    .filter(([, id]) => ids.includes(id))
    .map(([platform]) => platform)
}

export function buildOrdersList(
  res: OrderListResponse,
  opts: { search: string; channels: ChannelId[]; range: DateRange },
): OrdersList {
  /*
   * FROM THE ROWS, not from the range — a one-day range is not one date.
   *
   * The rule this replaces was `dayCount(opts.range) > 1`, on the reasoning
   * that one day in the window means every row is that day. A restaurant's day
   * does not end at midnight: at the DEFAULT one-day range this account's list
   * runs `12:58am · 12:02am · 11:59pm` down the screen, newest-first by
   * instant, with 12:xx belonging to the following calendar date. That is the
   * precise symptom the day stamp was added to cure — a column that looks like
   * a broken sort — and the range proxy switched it off in the one view every
   * reader opens on.
   *
   * Asking the rows is also strictly more correct at every other range: seven
   * days that happen to hold one trading date get no repeated column, and one
   * day that crosses midnight gets the stamp it needs. `clockDate` reads the
   * same `getUTC*` clock `stampTime` prints, so the question asked here is
   * exactly the one the column answers.
   */
  const withDay =
    new Set(res.rows.map((r) => clockDate(r.referenceTimeLocal))).size > 1
  return {
    toggles: buildToggles(opts.channels),
    search: opts.search,
    count: `${count(res.rows.length)} of ${count(res.totalCount)}`,
    // Read off the SAME response the strip reads. Not one fee recorded AND
    // none that could be estimated: only then does the heading say so.
    feesUnrecorded:
      res.totals.thirdPartyWithFees === 0 &&
      res.totals.thirdPartyEstimatedCount === 0 &&
      res.totals.thirdPartyNetSales > 0,
    nextCursor: res.nextCursor,
    rows: res.rows.map((r) => {
      const channel = channelOf(r.platform)
      const ticket = ticketOf(r)
      const fee = orderFee(r, res.feeRates?.get(r.storeId))
      return {
        key: r.id,
        href: `/dashboard/orders/${r.id}`,
        id: `#${r.externalDisplayId ?? r.otterOrderId}`,
        time: stampTime(r.referenceTimeLocal, withDay),
        channel: {
          label: PLATFORM_LABEL[r.platform] ?? r.platform,
          // The chip's `--pc`, which the prototype writes as `var(--ch-dd)`.
          // An unmapped platform inherits `.chip i`'s own fallback ink.
          tint: channel ? markVarFor(channel.id) : "var(--ink-3)",
        },
        items: count(r.itemCount),
        ticket: money(ticket, { cents: true }),
        fees: feeFigure(fee, { cents: true }),
        // In-house takes no commission, so nothing there is the truth. On a
        // marketplace with no fee and no rate it means nobody knows, and then
        // what is left is not known either.
        feesRecorded: fee.kind !== "unknown",
        net: money(fee.amount === null ? null : ticket - fee.amount, { cents: true }),
      }
    }),
  }
}

/**
 * The hours, and the spread of what the same hours normally do.
 *
 * `sec('Orders by hour', 'band = the last four ' + CD.dowName() + 's', chart({…
 * band: { lo: HLO, hi: HHI } …}))` — prototype line 4870. The band is the four
 * baseline weeks' own counts for that hour, floor to ceiling.
 *
 * It is built from `HourlyOrderPoint.groupOrderCounts`, NOT from
 * `avgOrderCount`: a `{lo, hi}` made from a mean is `{avg, avg}`, a band of
 * zero width drawn as if it were a range — the same defect as the prototype's
 * `ords * 0.92` orders band that `adapters/overview.ts` refuses. Task 4 had
 * only the mean and shipped a dashed baseline LINE instead; Task 4b published
 * the spread `readHourlyPatterns` was already fetching, so the line is gone.
 * A dashed series beside the band would be an EXTRA landmark, and ruling F-R8
 * never forgives an extra.
 *
 * An hour no baseline week has data for gets `null` on both edges — a hole in
 * the band, not a floor of zero. Zero would say "this hour normally takes
 * none", which is a claim; the hole says nothing, which is the truth. When NO
 * hour has a baseline behind it there is no band at all and the meta says so.
 *
 * The meta names the baseline from THIS range's own weekday. Hardcoding
 * "Thursdays" would be right one day in seven.
 */
export function buildOrdersByHour(
  hourly: HourlyOrderPoint[],
  cmp: OrderPatternsHourlyComparison | null,
  range: DateRange,
): OrdersByHour {
  const spreads = hourly.map((h) => h.groupOrderCounts ?? [])
  const hasBand = cmp !== null && spreads.some((g) => g.length > 0)

  return {
    meta: hasBand ? baselineMeta(range) : "not enough history to show a usual",
    hours: hourly.map((h) => ({ hour: h.hour, orders: h.orderCount })),
    chart: {
      type: "bars",
      h: 132,
      zero: true,
      labels: hourly.map((h) => h.label),
      alt: "Orders by hour",
      // One series and a band it is read against: nothing to name in a legend,
      // and `vs` indexes a SERIES, which the band is not.
      legend: false,
      vs: null,
      series: [
        { name: "Orders", color: "var(--ink)", data: hourly.map((h) => h.orderCount) },
      ],
      ...(hasBand
        ? {
            band: {
              lo: spreads.map((g) => (g.length ? Math.min(...g) : null)),
              hi: spreads.map((g) => (g.length ? Math.max(...g) : null)),
            },
          }
        : {}),
    },
  }
}

/** `shaded: the last four Thursdays`, built from the range rather than remembered. */
function baselineMeta(range: DateRange): string {
  const days = dayCount(range)
  if (days === 1) return `shaded: the last four ${WEEKDAYS[range.start.getDay()]}s`
  return `shaded: the same ${plural(days, "day")} in the four weeks before`
}

/* ── One order: its lines ─────────────────────────────────────────────── */

/**
 * The order's items and their modifiers, in the order they are drawn — each
 * modifier directly under the item that carries it, which is what the
 * prototype's indented `&mdash;` row means.
 */
export function flattenOrderLines(order: OrderDetail): OrderLine[] {
  const lines: OrderLine[] = []
  for (const item of order.items) {
    lines.push({
      key: `i:${item.id}`,
      name: item.name,
      modifier: false,
      skuId: item.skuId,
      quantity: item.quantity,
      // Otter's `price` is for ONE; the line was charged for all of them.
      // price × quantity × the item's quantity equals the ticket on every
      // order checked (`add-on-uses.ts`).
      price: item.price * item.quantity,
    })
    for (const sub of item.subItems) {
      lines.push({
        key: `s:${sub.id}`,
        name: sub.name,
        modifier: true,
        skuId: sub.skuId,
        quantity: sub.quantity,
        // The same count daily food cost uses: per one of the item, times
        // how many of the item, times the pack rule.
        uses:
          sub.quantity *
          item.quantity *
          packToppingMultiplier(item.name, sub.name, sub.subHeader),
        price: sub.price * sub.quantity * item.quantity,
      })
    }
  }
  return lines
}

/** As much of an `OtterItemMapping` row as the fallback needs. */
interface ItemMappingRow {
  /** NULLABLE. Legacy rows were mapped before Otter SKUs were stored. */
  skuId: string | null
  otterItemName: string
  recipeId: string
}

/** `OtterSubItemMapping`. `skuId` is non-null and is its own `@@unique` key. */
interface SubItemMappingRow {
  skuId: string
  recipeId: string
}

/**
 * `resolveLineCosts`' `recipeBySku`, resolved against a mapping table whose
 * key is only sometimes a sku.
 *
 * `OtterItemMapping` is unique on `(storeId, otterItemName)` and its `skuId`
 * is nullable — "Legacy rows may leave this null", says the schema. So an item
 * line matches on `skuId` when the mapping carries one and on `otterItemName`
 * when it does not, and a sku match WINS over a name match: a row that has
 * been given a sku is the row someone confirmed most recently, and the name on
 * an older row can have drifted ("Double Slider" → "Double Slider (2026)").
 *
 * Sub-items need no fallback at all. Both halves write into ONE map because
 * that is what `resolveLineCosts` reads, and the two sku namespaces are
 * disjoint in practice — an item sku and a sub-item sku colliding would be an
 * Otter data fault, and the item mapping would win it.
 *
 * A line with neither match is simply absent from the map, which
 * `resolveLineCosts` reports as `unmapped` — never a zero cost, which would
 * price a recipe nobody has written at nothing and read as pure margin.
 */
export function buildRecipeBySku(
  lines: OrderLine[],
  itemMappings: ItemMappingRow[],
  subMappings: SubItemMappingRow[],
): Map<string, string> {
  const bySku = new Map<string, string>()
  const byName = new Map<string, string>()
  for (const m of itemMappings) {
    if (m.skuId) bySku.set(m.skuId, m.recipeId)
    byName.set(m.otterItemName, m.recipeId)
  }
  const bySubSku = new Map(subMappings.map((m) => [m.skuId, m.recipeId]))

  const out = new Map<string, string>()
  for (const line of lines) {
    // An open item has no SKU to look up; it can still resolve by name.
    const recipeId = line.modifier
      ? (line.skuId === null ? undefined : bySubSku.get(line.skuId))
      : ((line.skuId === null ? undefined : bySku.get(line.skuId)) ?? byName.get(line.name))
    if (recipeId) out.set(lineSku(line), recipeId)
  }
  return out
}

/**
 * The order's OWN commission as a share of what the customer was charged.
 *
 * Not `Channel.commission`: that is the trade's published rate, and this order
 * has a recorded figure. A DoorDash order billed at a promotional rate should
 * print the rate it was billed at.
 *
 * The denominator is `ticketOf`, NOT the sum of the drained lines. It was the
 * line sum, with a docstring arguing that it "has to be the number a reader can
 * add up on the page" — which is true of the Items table's total row (rule 1)
 * and false of a RATE. On a partially-drained order the line sum is a fraction
 * of the ticket, so dividing by it inflated the rate without limit: an order
 * charged $36.65 with $9.16 of commission and one $12.00 line on file read
 * **76%** instead of 25%, and every per-line margin under it was wrong to
 * match.
 *
 * What the old denominator bought was `Σ line.keep === ticket − commission`.
 * That equality is not something to preserve — on a partly-drained order those
 * two figures SHOULD differ, and the difference is exactly the lines not yet on
 * file. The Items section's own meta says how many that is.
 */
export function commissionRateOf(order: FeeOrder, store?: StoreCommissionRates | null): number | null {
  const ticket = ticketOf(order)
  const fee = orderFee(order, store)
  if (fee.amount === null) return null
  return ticket > 0 ? fee.amount / ticket : 0
}

type FeeOrder = Pick<
  OrderDetail,
  "platform" | "fulfillmentMode" | "orderStatus" | "subtotal" | "discount" | "commission"
>

/** Every money figure the order page prints, derived once from the lines. */
interface OrderMoney {
  /** The order's ticket, from `ticketOf` — `subtotal + discount`. */
  ticket: number
  /** Null when no fee was sent and the store has no rate for it. */
  commission: number | null
  /** `commission` is the store's rate, not a fee the marketplace sent. */
  estimated: boolean
  rate: number | null
  /** Ticket less commission; null when the commission is not known. */
  keep: number | null
  /** Σ of the lines that ARE costed, or `null` when not one of them is. */
  cost: number | null
  uncosted: number
}

function orderMoney(order: OrderDetail, costs: LineCost[], store?: StoreCommissionRates | null): OrderMoney {
  // NOT `Σ l.price`. See `ticketOf`: summing the drained lines under-reports a
  // partially-drained order, and the list beside it does not. With no lines on
  // file the order's own columns are all there is, and the Items section says
  // so rather than drawing a $0.00 ticket.
  const ticket = ticketOf(order)
  const fee = orderFee(order, store)
  const costed = costs.filter((l) => l.cost !== null)
  return {
    ticket,
    commission: fee.amount,
    estimated: fee.kind === "estimated" && fee.amount > 0,
    rate: commissionRateOf(order, store),
    keep: fee.amount === null ? null : ticket - fee.amount,
    // Zero costed lines is an absence, not a free order. A `0` here would
    // print a 100% contribution margin on an order nobody has priced.
    cost: costed.length === 0 ? null : costed.reduce((t, l) => t + (l.cost ?? 0), 0),
    uncosted: costs.length - costed.length,
  }
}

/* ── One order: the sections ──────────────────────────────────────────── */

/** `Order #4821` / `DoorDash · Aug 21, 9:32pm · 3 items` — prototype line 6570. */
export function buildOrderHead(order: OrderDetail): { title: string; sub: string } {
  return {
    title: `Order #${order.externalDisplayId ?? order.otterOrderId}`,
    sub: [
      PLATFORM_LABEL[order.platform] ?? order.platform,
      clockStamp(order.referenceTimeLocal),
      plural(order.items.length, "item"),
    ].join(" · "),
  }
}

/**
 * Five cells, in the prototype's order — and, per ruling O-R2, not one of them
 * carries a `reference`. Nothing in this schema publishes a per-order target.
 */
export function buildOrderStrip(
  order: OrderDetail,
  costs: LineCost[],
  store?: StoreCommissionRates | null,
): StripCell[] {
  const m = orderMoney(order, costs, store)
  const label = PLATFORM_LABEL[order.platform] ?? order.platform
  const house = channelOf(order.platform)?.id === "house"
  const contribution = m.cost === null || m.keep === null ? null : m.keep - m.cost

  return [
    {
      label: "Ticket",
      value: money(m.ticket, { cents: true }),
      delta: house ? "your own prices" : `${label} prices`,
    },
    {
      label: "App fee",
      // An em dash, not `$0.00`: an in-house order has no marketplace to have
      // taken a share. Same rule as the list's Fees column.
      // One whose fee has not arrived is a different dash and says so.
      value: m.commission !== null && m.commission > 0 ? `−${money(m.commission, { cents: true })}` : DASH,
      delta:
        m.commission === null || m.rate === null
          ? "app fee not in yet"
          : m.commission > 0
            ? `${m.estimated ? "estimated, " : ""}${pct(m.rate * 100, { scaled: true })} of ticket`
            : "no app took a share",
      deltaTone: m.commission === null || m.commission > 0 ? "is-down" : "is-flat",
    },
    {
      label: AFTER_APP_FEES,
      value: money(m.keep, { cents: true }),
      delta: m.rate === null ? "app fee not in yet" : `${pct((1 - m.rate) * 100, { scaled: true })} of ticket`,
    },
    {
      label: FOOD_COST,
      value: m.cost === null ? DASH : `−${money(m.cost, { cents: true })}`,
      delta:
        m.cost === null
          ? "no food cost on file"
          : m.uncosted === 0
            ? "every item has a food cost"
            : `${plural(m.uncosted, "item")} with no food cost`,
      deltaTone: m.uncosted > 0 || m.cost === null ? "is-down" : undefined,
    },
    {
      label: LEFT_AFTER,
      value: money(contribution, { cents: true }),
      // Rule 2 again, one level up: a comped order has no share to state.
      delta:
        contribution === null || m.keep === null
          ? m.keep === null
            ? "app fee not in yet"
            : "no food cost to subtract"
          : m.keep === 0
            ? DASH
            : `${pct((contribution / m.keep) * 100, { scaled: true })} of what is left after app fees`,
      deltaTone: contribution === null ? "is-flat" : undefined,
    },
  ]
}

/**
 * The lines, a total row that is the SUM OF THE ROWS ABOVE IT, and the chain
 * from that total to the order's own ticket.
 *
 * Rule 1, and the reason this function is handed `costs` rather than a number:
 * `OtterOrder.total` carries tax and can disagree with the lines by more than
 * rounding, and a total row that disagrees with the column a reader is looking
 * at destroys the only thing a table like this is for.
 *
 * ## Why there is a chain under the total at all
 *
 * The strip above this table prints `ticketOf(order)` and this table's Total
 * printed `Σ line.price`, and the page said nothing about the difference.
 * Measured over the 500 most recently drained orders (2026-08-26):
 *
 *   Σ line.price === ticket (nothing to say)              264
 *   Σ line.price  >  ticket (an order-level discount)     176
 *   Σ line.price  <  ticket (lines missing or partial)     60
 *
 * — so the gap was the state of 47% of orders, not an edge case, and it has
 * TWO causes that need two different treatments.
 *
 * **The discount is not a shortfall.** It is distributed across the lines by
 * `lineScale`, so the price column is what the customer paid and the Total is
 * the ticket. Nothing is left to reconcile and no row is drawn; the meta says
 * the discount was applied, because a reader holding the receipt would
 * otherwise find every line a few cents light with no explanation.
 *
 * **Missing lines are a shortfall and cannot be reconciled**, because the data
 * is absent — Otter delivers an order first and its lines later, and 60 of 500
 * were still short. That one is drawn: a "not on any line here" term and the
 * ticket beneath it as the sum, so the table reaches the same figure the strip
 * does with the difference stated rather than implied. `lineScale` never
 * scales lines UP, so this residual is never negative.
 *
 * `order` is here for the ticket, and for the meta — specifically to tell
 * "this order has no lines" apart from "this order's lines have not been
 * drained from Otter yet".
 */
export function buildOrderItems(
  order: OrderDetail,
  costs: LineCost[],
  store?: StoreCommissionRates | null,
): OrderItems {
  const rows: OrderItemRow[] = costs.map((l) => ({
    key: l.key,
    name: l.name,
    modifier: l.modifier,
    qty: count(l.quantity),
    price: money(l.charged, { cents: true }),
    keep: money(l.keep, { cents: true }),
    cost: l.cost === null ? "no food cost" : money(l.cost, { cents: true }),
    margin: marginFigure(l.keep, l.cost),
    uncosted: l.cost === null,
  }))

  const qty = costs.reduce((t, l) => t + l.quantity, 0)
  const listed = costs.reduce((t, l) => t + l.price, 0)
  const price = costs.reduce((t, l) => t + l.charged, 0)
  const rate = commissionRateOf(order, store)
  const keep = rate === null ? null : costs.reduce((t, l) => t + (l.keep ?? 0), 0)
  const costed = costs.filter((l) => l.cost !== null)
  const cost = costed.length === 0 ? null : costed.reduce((t, l) => t + (l.cost ?? 0), 0)

  const items = costs.filter((l) => !l.modifier).length
  const modifiers = costs.length - items

  const ticket = ticketOf(order)
  // A cent, not zero: `charged` is a float product and the column is printed
  // to cents, so a residual smaller than what the table can draw is not a
  // residual — it is a row that would read "$0.00 not on any line here".
  const shortfall = ticket - price
  const missing = costs.length > 0 && shortfall >= 0.005
  const spread = costs.length > 0 && listed - price >= 0.005

  const reconcile: OrderReconcileRow[] = missing
    ? [
        {
          key: "missing",
          label: "Items not listed here",
          price: money(shortfall, { cents: true }),
          // The same rate the lines were charged at. The absent lines paid the
          // marketplace too, which is why "Net to you" beside this table is
          // larger than the after-commission total above.
          keep: money(rate === null ? null : shortfall * (1 - rate), { cents: true }),
          strong: false,
        },
        {
          key: "ticket",
          label: "Ticket",
          price: money(ticket, { cents: true }),
          keep: money(rate === null ? null : ticket * (1 - rate), { cents: true }),
          strong: true,
        },
      ]
    : []

  const meta: string[] = []
  if (costs.length > 0) {
    meta.push(plural(items, "item"))
    if (modifiers > 0) meta.push(plural(modifiers, "add-on"))
    if (spread) meta.push(`${money(listed - price, { cents: true })} off, spread across the items`)
    if (missing) meta.push(`${money(shortfall, { cents: true })} of the ticket is for items not listed here`)
  }

  return {
    meta:
      costs.length === 0
        ? order.detailsFetchedAt === null
          ? "items not loaded yet"
          : "no items on this order"
        : meta.join(" · "),
    rows,
    total: {
      key: "total",
      name: "Total",
      modifier: false,
      qty: count(qty),
      price: money(price, { cents: true }),
      keep: money(keep, { cents: true }),
      cost: cost === null ? "no food cost" : money(cost, { cents: true }),
      margin: marginFigure(keep, cost),
      uncosted: cost === null,
    },
    reconcile,
  }
}

/**
 * The chain from ticket to contribution, drawn as arithmetic — and the prose
 * under it for the money that did not move.
 *
 * **Rule 3: tax is stated and is not subtracted.** The prototype's own comment
 * at line 6600 records this exact bug being repaired: tax was drawn as a
 * `<span class="op">` subtraction and then not applied, so the net printed
 * underneath it was the ticket less commission alone. Every row here IS summed
 * into the figure below it, which is also what `MathLines` documents about
 * itself — so the tax figure lives in `note` and nowhere else.
 *
 * THE TIP IS THE SAME DECISION and the prototype does NOT make it. Its panel
 * carries a `+ tip passed through` row, which is inert only because its
 * fixture's tip is `$0.00`; on a real order that row would be an operation
 * drawn and then not applied, because `o.net` is `ticket × (1 − rate)` with no
 * tip in it. Rather than port a bug that has not fired yet, the tip is stated
 * beside the tax.
 */
export function buildOrderKeep(
  order: OrderDetail,
  costs: LineCost[],
  store?: StoreCommissionRates | null,
): OrderKeep {
  const m = orderMoney(order, costs, store)
  const label = PLATFORM_LABEL[order.platform] ?? order.platform
  const house = channelOf(order.platform)?.id === "house"

  const rows: MathRow[] = [
    {
      key: "ticket",
      label: house ? "Ticket, as you charged it" : `Ticket, as charged on ${label}`,
      value: money(m.ticket, { cents: true }),
    },
  ]
  if (m.commission === null || m.rate === null) {
    rows.push({ key: "commission", label: "− app fee", op: true, value: "not in yet" })
  } else if (m.commission > 0) {
    rows.push({
      key: "commission",
      label: `− app fee ${m.estimated ? "estimated " : ""}${pct(m.rate * 100, { scaled: true })}`,
      op: true,
      value: `−${money(m.commission, { cents: true })}`,
    })
  }
  rows.push({
    key: "net",
    label: AFTER_APP_FEES,
    strong: true,
    rule: true,
    value: money(m.keep, { cents: true }),
  })
  if (m.cost !== null) {
    rows.push({
      key: "food",
      label: "− food cost",
      op: true,
      noBorder: true,
      value: `−${money(m.cost, { cents: true })}`,
    })
    rows.push({
      key: "contribution",
      label: LEFT_AFTER,
      strong: true,
      noBorder: true,
      value: money(m.keep === null ? null : m.keep - m.cost, { cents: true }),
    })
  }

  const sentences: string[] = []
  if (m.commission === null) {
    sentences.push(
      `${label} has not sent its fee for this order and the store has no rate on file for it, so ` +
        "what is left cannot be worked out yet.",
    )
  } else if (m.estimated) {
    sentences.push(
      `${label} has not sent its fee for this order. The fee here is worked out from the rate on ` +
        "the store's page, until the real one arrives.",
    )
  }
  if (order.tax > 0) {
    sentences.push(
      `${money(order.tax, { cents: true })} of sales tax was collected by ` +
        `${house ? "the register" : label}. It is not in any figure above.`,
    )
  }
  if (order.tip > 0) {
    sentences.push(
      `${money(order.tip, { cents: true })} of tip was collected. It is not in any figure above.`,
    )
  }
  if (m.cost === null) {
    sentences.push(
      "Nothing on this order has a recipe, so there is no food cost to take off.",
    )
  } else if (m.uncosted > 0) {
    sentences.push(
      `${plural(m.uncosted, "item")} on this order ${m.uncosted === 1 ? "has" : "have"} no ` +
        "food cost, so less is really left than this shows.",
    )
  }

  return { rows, note: sentences.join(" ") }
}

/**
 * `sec('Timeline', 'from the POS', kv(…))` — prototype line 6608, with the
 * rows this schema can actually fill.
 *
 * The prototype prints Placed / Accepted / Ready / Collected / Synced. Otter
 * gives us ONE timestamp on the order (`referenceTimeLocal`) plus two of our
 * own, and two STATUSES with no times against them. Inventing an "Accepted
 * 9:32:41pm" would be drawing a timeline out of nothing, so the section states
 * what it has and the missing steps are simply absent.
 */
export function buildOrderTimeline(order: OrderDetail): KvRow[] {
  return [
    { label: "Placed", value: clockStamp(order.referenceTimeLocal) },
    { label: "Status", value: otterWord(order.orderStatus) },
    {
      label: "Items loaded",
      value: order.detailsFetchedAt === null ? "not yet" : instantStamp(order.detailsFetchedAt),
      tone: order.detailsFetchedAt === null ? "warn" : undefined,
    },
    { label: "Came in here", value: instantStamp(order.syncedAt) },
  ]
}

/**
 * `sec('Platform', …, kv(…))` — prototype line 6610.
 *
 * The prototype's payout id and payout date are NOT here: `payout`,
 * `payout_id` and `payout_date` live on Otter's `customer_orders` dataset and
 * this schema persists none of them on `OtterOrder`. Neither is the payment
 * method — `multi_value_pos_payment_method` is a daily-summary dimension, not
 * an order field. Four rows that are true beat six with two invented.
 */
export function buildOrderPlatform(order: OrderDetail): KvRow[] {
  return [
    { label: "Channel", value: PLATFORM_LABEL[order.platform] ?? order.platform },
    { label: "Order number", value: order.externalDisplayId ?? DASH },
    { label: "How it went out", value: otterWord(order.fulfillmentMode) },
    { label: "Store", value: order.storeName },
    { label: "Customer", value: order.customerName ?? DASH },
  ]
}

/**
 * One queue item per DISTINCT unmapped sku, and an EMPTY section when there
 * are none.
 *
 * Rule 4. `empty` rather than `ready([])`: `Section` renders an empty section
 * as an empty section, and a "Needs you" heading over a zero-length list is a
 * page asking a reader to look at nothing. `no_match` is the reason because
 * the queue is a filter over this order's lines that caught nothing — there is
 * a way out of it (map the sku, or open another order), which `pre_open` does
 * not have.
 *
 * `carriedBySku` is how many of this account's order lines over the lookback
 * carried that sku — the prototype's "sells 188 times a period". A sku with no
 * count on file leads with an em dash rather than a `0`, because zero would
 * say the item never sells, which is the opposite of why it is on this list.
 * No `act` is wired: `QueueItem`'s `act`/`onAct` pair is inseparable by
 * construction and a function cannot cross the RSC boundary, so the page that
 * knows where "map the modifier" goes attaches it.
 */
export function buildNeedsYou(
  lines: OrderLine[],
  costs: LineCost[],
  carriedBySku: Map<string, number>,
): SectionData<QueueItem[]> {
  const skuByKey = new Map(lines.map((l) => [l.key, l]))
  const seen = new Map<string, { name: string; modifier: boolean; reason: string }>()

  for (const c of costs) {
    if (c.cost !== null) continue
    const line = skuByKey.get(c.key)
    if (!line) continue
    if (seen.has(lineSku(line))) continue
    seen.set(lineSku(line), {
      name: c.name,
      modifier: c.modifier,
      reason:
        c.uncostedReason === "partial"
          ? "at least one ingredient in its recipe has no price"
          : "it has no recipe",
    })
  }

  if (seen.size === 0) return empty<QueueItem[]>("all_clear")

  const items: QueueItem[] = [...seen].map(([skuId, l]) => {
    const carried = carriedBySku.get(skuId) ?? null
    return {
      key: skuId,
      tone: "warn" as const,
      lead: count(carried),
      unit: "orders",
      title: `${l.modifier ? "An add-on" : "An item"} has no food cost: ${l.name}`,
      // The prototype's `act: 'Map the modifier'` — and where it goes, which
      // the prototype leaves to a global `data-goto` delegate we do not have.
      // The two destinations are genuinely different pages: an unmapped ITEM
      // is given a recipe in the catalogue, an unmapped MODIFIER gets one on
      // the Add-ons page. Sending both to one of them would be a button
      // that lands the reader somewhere they cannot do the thing it named.
      act: l.modifier ? "Link the add-on" : "Give it a recipe",
      href: l.modifier ? "/dashboard/menu/add-ons" : "/dashboard/menu/catalog",
      body:
        `${l.name} is on this order and ${l.reason}, so every order with it ` +
        `shows more left than there really was. ` +
        (carried === null
          ? "How often it sells is not known yet."
          : `It sold ${count(carried)} time${carried === 1 ? "" : "s"} in the last ${CARRIED_LOOKBACK_DAYS} days.`),
    }
  })
  return ready(items)
}

/* ── The entry points ─────────────────────────────────────────────────── */

/**
 * The comparison's orders, summed over the windows it actually names.
 *
 * One window for `prev` and `year`; FOUR for `weekday`, which is why this is a
 * loop rather than a call. The four are loaded in parallel and their counters
 * added, and `ComparisonContext.divisor` still does the dividing — so the
 * arithmetic downstream is untouched and only the population it runs over is
 * corrected.
 *
 * Every field is a COUNTER over the matched range (`order-actions.ts`'s
 * `OrderListTotals`), so summing them is the same reduction the action does
 * within one window. `rows`, `platforms` and `nextCursor` stay empty: the
 * strip reads `totalCount` and `totals` and nothing else, which is why the
 * single-window load already asked for `summaryOnly`.
 */
/** Exported for its test; the adapter is its only caller. */
export async function loadComparisonOrders(
  filters: Parameters<typeof getOrdersList>[0],
  windows: DateRange[],
  /** Stop each window's last day at this time (`HH:MM:SS`), as the range's own last day stops. */
  endTime?: string,
): Promise<OrderListResponse> {
  const parts = await Promise.all(
    windows.map((w) =>
      getOrdersList({
        ...filters,
        startDate: isoDay(w.start),
        endDate: isoDay(w.end),
        ...(endTime ? { endTime } : {}),
        cursor: null,
        // One row is enough: every figure the comparison feeds comes off
        // `totals` and `totalCount`, which cover the whole matched range.
        limit: 1,
        // And one QUERY is enough per window, which is what that sentence
        // implies and what this asks for. `limit: 1` still bought a page of
        // rows, the pending-details count, the platform list and three
        // marketplace aggregates — eight round trips to read `totalCount` and
        // `totals.netSales`. See `OrderListFilters.summaryOnly`.
        summaryOnly: true,
      }),
    ),
  )
  const total = (pick: (r: OrderListResponse) => number) =>
    parts.reduce((acc, r) => acc + pick(r), 0)
  return {
    rows: [],
    nextCursor: null,
    platforms: [],
    totalCount: total((r) => r.totalCount),
    undrainedCount: total((r) => r.undrainedCount),
    totals: {
      orders: total((r) => r.totals.orders),
      netSales: total((r) => r.totals.netSales),
      // Unknown in any window is unknown in the sum — never read as $0.
      commission: parts.some((r) => r.totals.commission === null)
        ? null
        : total((r) => r.totals.commission ?? 0),
      commissionRecorded: total((r) => r.totals.commissionRecorded),
      commissionEstimated: total((r) => r.totals.commissionEstimated),
      thirdPartyEstimatedCount: total((r) => r.totals.thirdPartyEstimatedCount),
      thirdPartyUnknownCount: total((r) => r.totals.thirdPartyUnknownCount),
      thirdPartyNetSales: total((r) => r.totals.thirdPartyNetSales),
      thirdPartyCount: total((r) => r.totals.thirdPartyCount),
      thirdPartyWithFees: total((r) => r.totals.thirdPartyWithFees),
    },
  }
}

/**
 * The desk and phone orders lists, as three promises.
 *
 * Task 3. What changed from the awaited version below is only WHEN the awaits
 * happen: the three loads still start together, but the record handed back
 * carries one promise per section instead of one finished object, so
 * `Orders by hour` paints the moment `getHourlyPatternsForRange` answers and
 * does not wait on the list query, and vice versa. Not a hypothetical: the
 * hourly rollup and the order list are different queries over different
 * tables and routinely differ by hundreds of milliseconds.
 *
 * `strip` and `list` share the ONE list load on purpose — the strip counts the
 * orders the table lists, and two loads would be two answers.
 */
export function getOrdersSectionPromises(
  input: OrdersSectionsInput,
): StreamedSections<OrdersSections> {
  const { range, storeId } = input
  const channels = input.channels ?? []
  const search = input.search ?? ""
  const comparisonId: ComparisonId = input.comparisonId ?? "none"
  // The windows the comparison MEASURES, which for `weekday` is four of them.
  // This used to load `comparisonRange(...)` — their contiguous hull, 22 days
  // wide for a single day — as one window, while `comparisonContext` divided
  // its orders and its net sales by four. See `comparisonWindows`.
  const cmpWindows = comparisonId === "none" ? null : comparisonWindows(range, comparisonId)
  // Whether the range's last day is over. While it is not, the windows stop at
  // the same time of day: a morning against whole days reads as a collapse.
  const cutP: Promise<OrdersCut> =
    cmpWindows === null
      ? Promise.resolve({ kind: "whole" })
      : loadOrdersCut({ range, storeId, accountId: input.accountId, now: input.now ?? new Date() })

  const filters = {
    storeId,
    // Every slug behind the pressed toggles. Empty is every channel — see
    // `OrderListFilters.platforms`, which reads `[]` as no filter at all.
    platforms: platformsForChannels(channels),
    search,
    startDate: isoDay(range.start),
    endDate: isoDay(range.end),
    limit: input.limit,
    cursor: input.cursor ?? null,
  }

  const listP = classify(() => getOrdersList(filters), { retryAction: "retryOrders" })

  // The comparison is its own load and its own failure: a strip that lost
  // its figures because the PRIOR period would not load would be a worse
  // page than one whose deltas simply read "no comparison set".
  const cmpP = classify<OrderListResponse | null>(
    async () => {
      const cut = await cutP
      if (cmpWindows === null || cut.kind === "unknown") return null
      if (cut.kind === "whole") return loadComparisonOrders(filters, cmpWindows)
      return loadComparisonOrders(filters, comparisonWindows(cut.window, comparisonId) ?? cmpWindows, cut.time)
    },
    { retryAction: "retryComparison" },
  )
  // `comparisonContext` types its scope as a `Statement`, which is not what
  // this page compares. Its label, short form and DIVISOR are the decisions
  // worth reusing — they are the ones two pages must not answer differently —
  // so the context is built with a null scope and `on` is restated here.
  const cmpContext = (cmpList: OrderListResponse | null, cut: OrdersCut): ComparisonContext => {
    const cmp = comparisonContext(comparisonId, null)
    return {
      ...cmp,
      ...(cut.kind === "until" ? { label: `the same time, ${cmp.label.replace(/^the /, "")}` } : {}),
      on: comparisonId !== "none" && cmpList !== null,
      partDay:
        cut.kind === "unknown"
          ? { waits: cut.today ? TODAY_WAITS : "orders are still loading, so no comparison yet", pair: null }
          : null,
    }
  }

  const hourlyP = classify(
      () =>
        getHourlyPatternsForRange(
          { kind: "custom", startDate: isoDay(range.start), endDate: isoDay(range.end) },
          storeId ?? undefined,
        ),
      {
        retryAction: "retryHourly",
        /*
         * `getHourlyPatternsForRange` catches its own errors and returns
         * `{ hourly: emptyHourly(), hourlyComparison: null }` — 24 zeroed
         * hours — and returns `null` outright with no session. Without this,
         * both arrive as a READY chart: a failed query would draw 24 bars of
         * zero and a reader would take it for a dead trading day.
         *
         * `classify` cannot see that, because nothing threw. So emptiness is
         * decided here, on the value: no hours at all, or no order in any of
         * them.
         */
      isEmpty: (v) => v === null || v.hourly.every((h) => h.orderCount === 0),
    },
  )

  return {
    plain: guardSection(
      Promise.all([listP, cmpP, cutP]).then(([listSd, cmpSd, cut]) => {
        const cmpList = dataOf(cmpSd)
        const cmp = cmpContext(cmpList, cut)
        return mapReady(listSd, (res) =>
          buildOrdersPlainFrom(res, cmpList, cmp, buildOrdersList(res, { search, channels, range }).rows),
        )
      }),
      "retryOrders",
    ),

    // The strip is the one section that waits on TWO loads, and it always did:
    // its deltas are this range read against the prior one.
    strip: guardSection(
      Promise.all([listP, cmpP, cutP]).then(([listSd, cmpSd, cut]) => {
        const cmpList = dataOf(cmpSd)
        const cmp = cmpContext(cmpList, cut)
        return mapReady(listSd, (res) => buildOrdersStrip(res, cmpList, cmp))
      }),
      "retryOrders",
    ),

    list: guardSection(
      listP.then((listSd) => mapReady(listSd, (res) => buildOrdersList(res, { search, channels, range }))),
      "retryOrders",
    ),

    byHour: guardSection(
      hourlyP.then((hourlySd) =>
        mapReady(hourlySd, (h) =>
          buildOrdersByHour(h?.hourly ?? [], h?.hourlyComparison ?? null, range),
        ),
      ),
      "retryHourly",
    ),
  }
}

/**
 * The same three sections, awaited.
 *
 * Kept because the island tests and any caller that genuinely needs the
 * finished record still want it, and because there must be exactly one place
 * that decides what each section holds — this is `awaitSections` over the
 * function above, not a second copy of it.
 */
export async function getOrdersSections(input: OrdersSectionsInput): Promise<OrdersSections> {
  return awaitSections(getOrdersSectionPromises(input))
}

/** Everything the order page's seven sections are built from, loaded once. */
interface LoadedOrder {
  order: OrderDetail
  lines: OrderLine[]
  costs: LineCost[]
  carriedBySku: Map<string, number>
  /** The order's store, for the fee rate on an order whose fee has not arrived. */
  store: StoreCommissionRates | null
}

export async function getOrderSections(input: OrderSectionsInput): Promise<OrderSections> {
  const { orderId, accountId } = input
  const today = input.today ?? new Date()

  const loaded: SectionData<LoadedOrder | null> = await classify(async () => {
    // ONE read of the order: the detail and the id of its store come back
    // together. `OrderDetail` carries the store's NAME and not its id, and
    // `OtterItemMapping` is keyed on `(storeId, otterItemName)` — a name lookup
    // would match the wrong store the moment two stores share a name.
    const loadedOrder = await getOrderDetailWithStoreId(orderId)
    if (!loadedOrder) return null
    const { order, storeId } = loadedOrder

    const lines = flattenOrderLines(order)
    const itemLines = lines.filter((l) => !l.modifier)
    const subLines = lines.filter((l) => l.modifier)
    // Modifiers are matched by sku only. An order with no modifier sku (no
    // modifiers, or none carrying a sku) would send a read that matches
    // nothing by construction (Prisma sends `1=0`), so it is skipped.
    const subSkus = subLines.map((l) => l.skuId).filter(isSku)

    const [itemMappings, subMappings, costByRecipe, storeRows] = await Promise.all([
      // BOTH halves of the nullable-sku fallback are asked for in ONE
      // query: rows whose sku matches, and rows whose NAME matches. Which
      // of the two wins is `buildRecipeBySku`'s decision, not the query's.
      prisma.otterItemMapping.findMany({
        where: {
          storeId,
          OR: [
            { skuId: { in: itemLines.map((l) => l.skuId).filter(isSku) } },
            { otterItemName: { in: itemLines.map((l) => l.name) } },
          ],
        },
        select: { skuId: true, otterItemName: true, recipeId: true },
      }),
      subSkus.length === 0
        ? []
        : prisma.otterSubItemMapping.findMany({
            where: { storeId, skuId: { in: subSkus } },
            select: { skuId: true, recipeId: true },
          }),
      batchRecipeCosts(accountId),
      // The request's one store query, shared with the shell.
      getAccountStoreRows(accountId),
    ])
    const store = storeRows.find((s) => s.id === storeId) ?? null

    const costs = resolveLineCosts({
      lines,
      recipeBySku: buildRecipeBySku(lines, itemMappings, subMappings),
      costByRecipe,
      commissionRate: commissionRateOf(order, store),
      ticket: ticketOf(order),
    })

    const carriedBySku = await countCarried(
      costs.filter((c) => c.cost === null).map((c) => c.key),
      lines,
      { accountId, today },
    )

    return { order, lines, costs, carriedBySku, store }
  }, { retryAction: "retryOrder", isEmpty: (v) => v === null })

  /*
   * One load, seven sections. `classify`'s `isEmpty` has already turned a
   * missing order into `empty`, so `mapReadyTo` only ever sees a real one —
   * but the union still carries the `null`, and narrowing it here rather than
   * asserting it away is what keeps that guarantee checkable.
   */
  const on = <T,>(f: (v: LoadedOrder) => T): SectionData<T> =>
    mapReadyTo(loaded, (v) => (v === null ? empty<T>("no_match") : ready(f(v))))

  return {
    plain: on(({ order, costs, store }) => {
      const m = orderMoney(order, costs, store)
      return buildOrderPlain({
        platform: PLATFORM_LABEL[order.platform] ?? order.platform,
        house: channelOf(order.platform)?.id === "house",
        ticket: m.ticket,
        commission: m.commission,
        estimated: m.estimated,
        rate: m.rate,
        keep: m.keep,
        cost: m.cost,
        uncosted: m.uncosted,
      })
    }),
    head: on(({ order }) => buildOrderHead(order)),
    strip: on(({ order, costs, store }) => buildOrderStrip(order, costs, store)),
    items: on(({ order, costs, store }) => buildOrderItems(order, costs, store)),
    keep: on(({ order, costs, store }) => buildOrderKeep(order, costs, store)),
    timeline: on(({ order }) => buildOrderTimeline(order)),
    platform: on(({ order }) => buildOrderPlatform(order)),
    // The one section that decides its own emptiness — rule 4 — so it is
    // flattened rather than mapped: an order that loaded with nothing to fix
    // is an EMPTY "Needs you", not a failed one.
    needsYou: (() => {
      const v = dataOf(loaded)
      if (v === null) return empty<QueueItem[]>("no_match")
      return buildNeedsYou(v.lines, v.costs, v.carriedBySku)
    })(),
  }
}

/**
 * How many of this account's order lines over the lookback carried each
 * unmapped sku — the prototype's "sells 188 times a period", measured.
 *
 * Items and sub-items are counted in their own tables because they ARE
 * different tables; a sku absent from the result simply has no count, and
 * `buildNeedsYou` prints an em dash for it rather than a zero.
 */
async function countCarried(
  uncostedKeys: string[],
  lines: OrderLine[],
  ctx: { accountId: string; today: Date },
): Promise<Map<string, number>> {
  const out = new Map<string, number>()
  if (uncostedKeys.length === 0) return out

  const byKey = new Map(lines.map((l) => [l.key, l]))
  const wanted = uncostedKeys.map((k) => byKey.get(k)).filter((l): l is OrderLine => l != null)
  // Open items have no SKU and so no carried count to look up.
  const itemSkus = [...new Set(wanted.filter((l) => !l.modifier).map((l) => l.skuId).filter(isSku))]
  const subSkus = [...new Set(wanted.filter((l) => l.modifier).map((l) => l.skuId).filter(isSku))]

  const since = new Date(ctx.today)
  since.setUTCDate(since.getUTCDate() - CARRIED_LOOKBACK_DAYS)

  /*
   * ANNOTATED, and that is load-bearing rather than decorative.
   *
   * This file shipped `orderItem: scope` written as `item: scope` — a relation
   * that does not exist on `OtterOrderSubItem` — and `npx tsc --noEmit` was
   * clean on it.
   *
   * Measured against this repo's generated client (`@/generated/prisma/client`
   * — NOT `@prisma/client`, which is a different, stale client here and will
   * mislead anyone probing this), for a `where` holding one VALID key beside
   * one bogus key, which is what every real `where` looks like:
   *
   *   where: { skuId: {...}, badKey: x }        inline literal    -> CLEAN  ✗
   *   const w: Prisma.XWhereInput = { ...same }  annotated const   -> TS2353 ✓
   *   const w = { ...same }; where: w            unannotated const -> CLEAN  ✗
   *
   * Only the annotation catches it. `groupBy`'s arg is a `Subset<T, …>`, and
   * once the literal has at least one key the generic can bind to, the bogus
   * one rides along unchecked.
   *
   * The trap for anyone re-deriving this: a `where` containing ONLY a bogus key
   * IS caught inline, so a minimal probe "proves" inline is safe. It is not —
   * that probe is unrepresentative of every `where` in this codebase. Probe the
   * realistic shape. (Both of this comment's earlier revisions were written
   * from the minimal probe and stated the rule backwards.)
   *
   * So: annotate every `where` you hoist, and do not read an inline `where` as
   * type-checked. `grep -rn "where: [a-z][A-Za-z0-9_]*,$" src` finds 17 hoisted
   * ones; ten name an unannotated const and are unchecked today.
   */
  const scope: Prisma.OtterOrderWhereInput = {
    store: { accountId: ctx.accountId },
    referenceTimeLocal: { gte: since },
  }
  const itemWhere: Prisma.OtterOrderItemWhereInput = {
    skuId: { in: itemSkus },
    order: scope,
  }
  const subWhere: Prisma.OtterOrderSubItemWhereInput = {
    skuId: { in: subSkus },
    orderItem: { order: scope },
  }

  const [items, subs] = await Promise.all([
    itemSkus.length === 0
      ? Promise.resolve([])
      : prisma.otterOrderItem.groupBy({
          by: ["skuId"],
          where: itemWhere,
          _count: { _all: true },
        }),
    subSkus.length === 0
      ? Promise.resolve([])
      : prisma.otterOrderSubItem.groupBy({
          by: ["skuId"],
          where: subWhere,
          _count: { _all: true },
        }),
  ])

  for (const r of [...items, ...subs]) if (r.skuId !== null) out.set(r.skuId, r._count._all)
  return out
}
