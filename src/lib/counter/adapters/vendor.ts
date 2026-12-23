import { prisma } from "@/lib/prisma"
import { getScopedStores } from "@/lib/account-stores"
import {
  BASKET_FLAT_PCT,
  BASKET_WEEKS,
  getVendorBasketTrends,
} from "@/lib/counter/vendor-basket"
import { isNonIngredientRow, tieOut } from "@/lib/invoice-charges"
import { normalizeVendorName, vendorMatchKey } from "@/lib/vendor-normalize"
import { displayName } from "@/lib/counter/adapters/vendors"
import { loadPacks } from "@/lib/counter/adapters/shown-units"
import { BILL_ITEM_SELECT, billPrice, billReading, type BillLine } from "@/lib/counter/bill-line"
import { priceWords } from "@/lib/counter/shown-unit"
import { plainName } from "@/lib/counter/plain-names"
import { invoiceStanding } from "@/lib/counter/page-words"
import { shortDay } from "@/lib/counter/when"
import { count, money, pct, plural, roughPct } from "@/lib/counter/format"
import { rangeLabel, toQueryBounds, type DateRange } from "@/lib/counter/date-range"
import type { ChartSpec } from "@/lib/counter/chart-geometry"
import {
  classify,
  guardSection,
  type StreamedSections,
} from "@/lib/counter/adapters/types"
import { mapReady, type SectionData } from "@/lib/counter/section-data"
import type { FigureProps, MListRow, Row } from "@/components/counter"

/**
 * One vendor — `P.vendor` (`docs/counter/counter-prototype.html`, the
 * `P.vendor` block).
 *
 * "One vendor: what you buy, what it costs now, and how reliable they are."
 *
 * Measured with the list page:
 * `docs/counter/measurements/2026-08-28-vendors.md`.
 *
 * ## A vendor has no id, and that is the schema's fault rather than a choice
 *
 * There is no `Vendor` table. A vendor exists only as `Invoice.vendorName`, a
 * free-text column carrying ten spellings of six suppliers, so the identity
 * this route addresses is a NAME. The URL segment is the normalized display
 * name — `normalizeVendorName`'s output, URL-encoded, which is what the
 * vendors list writes into every `href` — but what the segment is MATCHED
 * against is `vendorMatchKey`, the same key the list folds its rows on. The
 * two differ for a supplier the alias table has never seen, where the display
 * normalizer keeps whatever casing the invoice used; matching on the key is
 * what keeps this page's spend equal to the row that linked here. Either is
 * stable only as long as the alias table is (a rename there changes a URL),
 * and a name is the only handle available. A `Vendor` row with an id is the
 * right fix and is not this page's to make.
 *
 * ## Lead time again
 *
 * `VendorLeadTime` holds 0 rows and nothing in the schema records a promised
 * delivery date, so the prototype's `Median lead time · 1.8 days · fastest of
 * the five` has no source here any more than it did on the list. Same
 * substitution, same reason — see `headOf`.
 */

/** Invoices the table prints before it stops. */
const INVOICE_ROWS = 8
/** Overlapping items compared against other vendors. */
const BASKET_ROWS = 8
/** Rows on the phone's list. */
const PHONE_ROWS = 4
/** A basket gap smaller than this is not worth a reader's attention. */
const GAP_PCT = 2

export interface VendorHead {
  title: string
  sub: string
  cells: FigureProps[]
  phoneCells: FigureProps[]
}

export interface VendorSpend {
  chart: ChartSpec
  meta: string
  note: string
}

export interface VendorInvoices {
  rows: Row[]
  phoneRows: MListRow[]
  meta: string
  /** The phone shows fewer rows, so it cannot borrow the desk's count. */
  phoneMeta: string
  note: string
}

export interface VendorBasket {
  rows: Row[]
  meta: string
  note: string
}

export interface VendorSections {
  head: SectionData<VendorHead>
  spend: SectionData<VendorSpend>
  invoices: SectionData<VendorInvoices>
  basket: SectionData<VendorBasket>
}

interface VendorInput {
  /** The normalized display name, already decoded from the URL. */
  vendor: string
  storeId: string | null
  accountId: string
  range: DateRange
  today: Date
}

/* -- loading ---------------------------------------------------------- */

interface InvoiceRow {
  id: string
  number: string
  date: Date | null
  total: number
  lines: number
  gap: number | null
  status: string
  isReturn: boolean
}

interface BasketRow {
  ingredient: string
  ingredientId: string
  /** This vendor's newest price, worded. */
  mine: string
  /** The cheapest other vendor, or the last to bill for it when no two prices compare. */
  best: { vendor: string; price: string }
  /** Percent over the cheapest other vendor, per recipe unit; null when the two prices can't be compared. */
  gapPct: number | null
}

/** The newest line one vendor spelling billed for an ingredient. */
type PricedRow = BillLine & { cid: string; name: string; vendor: string; last: Date | null }

interface Loaded {
  name: string
  spellings: string[]
  invoices: InvoiceRow[]
  spendRange: number
  shareOfTotal: number | null
  broken: number
  cadence: number | null
  weekly: Array<{ week: string; spend: number }>
  ingredients: number
  basket: BasketRow[]
  /**
   * This vendor's own basket median, first week to last, from the ONE function
   * that computes it — `@/lib/counter/vendor-basket`. `P.vendor`'s fifth strip
   * cell is "Basket price · ▲ 12% · 30 days", and the vendors LIST has printed
   * the same figure since it was built. Recomputing it here would have been
   * the second implementation of one number, which is exactly what CLAUDE.md's
   * shared-figure rule forbids; the manifest recorded the choice as open
   * rather than guess at it, and the rule is the answer.
   */
  basketTrend: number | null
  rangeLabel: string
}

async function loadVendor(input: VendorInput): Promise<Loaded | null> {
  const { vendor, accountId, storeId, range, today } = input
  const { startDate, endDate } = toQueryBounds(range)

  const stores = await getScopedStores(accountId, storeId ?? null)
  const storeIds = stores.map((s) => s.id)

  // The basket trend comes from the shared function rather than a second
  // implementation — see `Loaded.basketTrend`. It reads its own eight weeks,
  // which is deliberately NOT this page's range: a basket direction needs a
  // run of weeks to be a direction at all, and the range control here can be
  // one day.
  const basketTrends = await getVendorBasketTrends({ accountId, today })

  // Every invoice in the range, then folded by normalized name — the SQL
  // cannot filter on a normalization it does not know about. THIS read carries
  // no line items: it is the whole account's range (the share-of-total
  // denominator needs every vendor's `totalAmount`, summed in the same order as
  // before) and the lines of every other vendor are nothing this page prints.
  // The lines are read below, for this vendor's invoices only.
  const all = await prisma.invoice.findMany({
    where: {
      accountId,
      ...(storeIds.length > 0 ? { storeId: { in: storeIds } } : {}),
      invoiceDate: { gte: startDate, lte: endDate },
      // A refused or duplicate copy is not money spent (the Vendors list's rule).
      status: { not: "REJECTED" },
    },
    select: {
      id: true,
      invoiceNumber: true,
      vendorName: true,
      invoiceDate: true,
      totalAmount: true,
      subtotal: true,
      taxAmount: true,
      status: true,
      isReturn: true,
    },
    orderBy: { invoiceDate: "desc" },
  })

  // Matched on the IDENTITY key, the same one the vendors list folds its rows
  // on. `normalizeVendorName` alone would gather only the spellings the alias
  // table knows, so a row the list merged by casing would open a detail page
  // holding a subset of its own invoices — and the two pages would print two
  // spend figures for one supplier.
  const key = vendorMatchKey(vendor)
  const mineRows = all.filter((i) => vendorMatchKey(i.vendorName) === key)
  if (mineRows.length === 0) return null

  // One read for the lines of this vendor's invoices (tenancy through the
  // invoice's `accountId`), grouped back onto them in the order they arrive —
  // the order Prisma's nested `lineItems` read gave.
  const lineRows = await prisma.invoiceLineItem.findMany({
    where: { invoiceId: { in: mineRows.map((i) => i.id) }, invoice: { accountId } },
    select: { invoiceId: true, productName: true, sku: true, extendedPrice: true },
  })
  const linesByInvoice = new Map<string, Array<{ productName: string; sku: string | null; extendedPrice: number }>>()
  for (const l of lineRows) {
    const bucket = linesByInvoice.get(l.invoiceId) ?? []
    bucket.push({ productName: l.productName, sku: l.sku, extendedPrice: l.extendedPrice })
    linesByInvoice.set(l.invoiceId, bucket)
  }
  const mine = mineRows.map((i) => ({ ...i, lineItems: linesByInvoice.get(i.id) ?? [] }))

  const totalSpend = all.reduce((t, i) => t + i.totalAmount, 0)
  const spendRange = mine.reduce((t, i) => t + i.totalAmount, 0)

  const invoices: InvoiceRow[] = mine.map((i) => {
    // `tieOut`, the one rule the Invoices page and the Approve gate read.
    const tie = tieOut(i.lineItems, { subtotal: i.subtotal, taxAmount: i.taxAmount, totalAmount: i.totalAmount })
    return {
      id: i.id,
      number: i.invoiceNumber,
      date: i.invoiceDate,
      total: i.totalAmount,
      lines: i.lineItems.length,
      gap: tie.reconciles ? null : tie.gap,
      status: i.status,
      isReturn: i.isReturn,
    }
  })

  // Weekly spend buckets, over the same eight weeks the list's trend uses.
  const weekOf = (d: Date) => {
    const x = new Date(d)
    x.setUTCDate(x.getUTCDate() - ((x.getUTCDay() + 6) % 7))
    return x.toISOString().slice(0, 10)
  }
  const buckets = new Map<string, number>()
  for (const i of mine) {
    if (!i.invoiceDate) continue
    const w = weekOf(i.invoiceDate)
    buckets.set(w, (buckets.get(w) ?? 0) + i.totalAmount)
  }

  const dates = mine
    .map((i) => i.invoiceDate)
    .filter((d): d is Date => d !== null)
    .sort((a, b) => a.getTime() - b.getTime())
  const gaps: number[] = []
  for (let i = 1; i < dates.length; i++) {
    gaps.push((dates[i].getTime() - dates[i - 1].getTime()) / 86_400_000)
  }
  gaps.sort((a, b) => a - b)
  const cadence =
    gaps.length === 0
      ? null
      : gaps.length % 2 === 0
        ? (gaps[gaps.length / 2 - 1] + gaps[gaps.length / 2]) / 2
        : gaps[Math.floor(gaps.length / 2)]

  // The basket: every canonical this vendor bills for, and the newest line
  // each vendor's spelling billed for it, with the pack that turns its price
  // into one per recipe unit.
  const priced = await prisma.$queryRaw<PricedRow[]>`
    SELECT DISTINCT ON (li."canonicalIngredientId", i."vendorName")
           li."canonicalIngredientId" AS cid, ci.name AS name, i."vendorName" AS vendor,
           li.sku, li."productName", li.quantity::float AS quantity, li.unit,
           li."packSize"::float AS "packSize", li."unitSize"::float AS "unitSize", li."unitSizeUom",
           li."unitPrice"::float AS "unitPrice", li."extendedPrice"::float AS "extendedPrice",
           i."invoiceDate" AS last
    FROM "InvoiceLineItem" li
    JOIN "Invoice" i ON i.id = li."invoiceId"
    JOIN "CanonicalIngredient" ci ON ci.id = li."canonicalIngredientId"
    WHERE i."accountId" = ${accountId} AND i.status <> 'REJECTED' AND li."unitPrice" > 0
    ORDER BY li."canonicalIngredientId", i."vendorName", i."invoiceDate" DESC NULLS LAST, li.id`

  // Keyed on the identity key for the same reason `mine` is, with the display
  // name carried alongside for the "From" column.
  const byIngredient = new Map<string, { name: string; byVendor: Map<string, PricedRow> }>()
  for (const row of priced) {
    // A delivery surcharge is not a basket item. It reaches this query because
    // the extractor filed two of them as canonical ingredients — see
    // `isNonIngredientRow` and the Ingredients page's own reach split.
    if (isNonIngredientRow(row.name)) continue
    const v = vendorMatchKey(row.vendor)
    const entry = byIngredient.get(row.cid) ?? { name: row.name, byVendor: new Map<string, PricedRow>() }
    const prev = entry.byVendor.get(v)
    // One row per RAW spelling, so the newest line across a vendor's
    // spellings is its price now, however rare that spelling is.
    if (!prev || (row.last?.getTime() ?? 0) > (prev.last?.getTime() ?? 0)) entry.byVendor.set(v, row)
    byIngredient.set(row.cid, entry)
  }

  const ourItems = [...byIngredient].filter(([, e]) => e.byVendor.has(key))
  const shared = ourItems.filter(([, e]) => e.byVendor.size > 1)
  const [items, packOf] =
    shared.length === 0
      ? [[], null]
      : await Promise.all([
          prisma.canonicalIngredient.findMany({ where: { accountId, id: { in: shared.map(([cid]) => cid) } }, select: BILL_ITEM_SELECT }),
          loadPacks(accountId),
        ])
  const itemOf = new Map(items.map((c) => [c.id, c]))

  const basket = shared.map(([cid, entry]): BasketRow => {
    const item = itemOf.get(cid) ?? null
    const unit = item?.recipeUnit && packOf ? packOf({ id: cid, name: entry.name, recipeUnit: item.recipeUnit }).unit : null
    const priceOf = (row: PricedRow) => ({ row, cost: unit ? (billReading(row, row.vendor, item)?.cost ?? null) : null })
    const ours = priceOf(entry.byVendor.get(key)!)
    const others = [...entry.byVendor].filter(([v]) => v !== key).map(([, row]) => priceOf(row))
    const comparable = ours.cost === null ? [] : others.filter((o) => o.cost !== null).sort((a, b) => a.cost! - b.cost!)
    // Nobody to compare with: name whoever billed for it last.
    const best = comparable[0] ?? others.sort((a, b) => (b.row.last?.getTime() ?? 0) - (a.row.last?.getTime() ?? 0))[0]
    const say = (p: typeof ours) => (p.cost !== null && unit ? priceWords(p.cost, unit) : billPrice(p.row.unitPrice, p.row.unit))
    return {
      ingredient: entry.name,
      ingredientId: cid,
      mine: say(ours),
      best: { vendor: normalizeVendorName(best.row.vendor), price: say(best) },
      gapPct: comparable[0] ? ((ours.cost! - comparable[0].cost!) / comparable[0].cost!) * 100 : null,
    }
  })

  return {
    name: vendor,
    spellings: [...new Set(mine.map((i) => i.vendorName))],
    invoices,
    spendRange,
    shareOfTotal: totalSpend > 0 ? (spendRange / totalSpend) * 100 : null,
    broken: invoices.filter((i) => i.gap !== null).length,
    cadence,
    weekly: [...buckets.entries()].sort().map(([week, spend]) => ({ week, spend })),
    ingredients: ourItems.length,
    // Biggest difference first; what can't be compared goes last.
    basket: basket.sort((a, b) => Math.abs(b.gapPct ?? 0) - Math.abs(a.gapPct ?? 0)),
    basketTrend: basketTrends.trend.get(vendor) ?? null,
    rangeLabel: rangeLabel(range, "custom"),
  }
}

/* -- helpers ---------------------------------------------------------- */

const cadenceText = (days: number | null) =>
  days === null ? "one delivery" : days < 1.5 ? "daily" : `every ${days.toFixed(1)} days`

/* -- sections --------------------------------------------------------- */

/**
 * The strip. Two of the prototype's five cells are replaced for the same
 * reason they were on the list: `VendorLeadTime` is empty and nothing records
 * a promised date, so `Median lead time` and the `Breaks, 90 days` figure that
 * leans on it have no source. Delivery cadence and the reconcile count take
 * their place, both named for what they measure.
 */
function headOf(d: Loaded): VendorHead {
  const spendCell: FigureProps = {
    label: "Spend",
    value: money(d.spendRange),
    delta:
      d.shareOfTotal === null
        ? d.rangeLabel
        : `${pct(d.shareOfTotal, { scaled: true })} of the total`,
    deltaTone: "is-flat",
  }
  const brokenCell: FigureProps = {
    label: "Doesn't add up",
    value: count(d.broken),
    delta:
      d.broken === 0
        ? "every invoice adds up"
        : `of ${count(d.invoices.length)} · we misread it, they billed it right`,
    deltaTone: d.broken > 0 ? "is-down" : "is-flat",
  }

  return {
    title: d.name,
    sub:
      `${count(d.invoices.length)} ${d.invoices.length === 1 ? "invoice" : "invoices"} in this range` +
      (d.spellings.length > 1 ? ` · bills under ${count(d.spellings.length)} names` : ""),
    cells: [
      spendCell,
      {
        label: "Invoices",
        value: count(d.invoices.length),
        delta: cadenceText(d.cadence),
        deltaTone: "is-flat",
      },
      {
        label: "Ingredients",
        value: count(d.ingredients),
        delta:
          d.basket.length === 0
            ? "none also bought elsewhere"
            : `${count(d.basket.length)} also bought elsewhere`,
        deltaTone: "is-flat",
      },
      brokenCell,
      // `P.vendor`'s fifth cell — "Basket price · ▲ 12% · 30 days". The FIGURE
      // is the shared one; only its words are this page's.
      {
        label: "Basket price",
        value:
          d.basketTrend === null
            ? "—"
            : Math.abs(d.basketTrend) < BASKET_FLAT_PCT
              ? "flat"
              : `${d.basketTrend > 0 ? "▲" : "▼"} ${Math.abs(d.basketTrend).toFixed(0)}%`,
        delta:
          d.basketTrend === null
            ? "needs two weeks of deliveries"
            : `over ${count(BASKET_WEEKS)} weeks`,
        deltaTone:
          d.basketTrend !== null && d.basketTrend >= BASKET_FLAT_PCT ? "is-down" : "is-flat",
      },
    ],
    phoneCells: [spendCell, brokenCell],
  }
}

/**
 * Spend by week — dollars, because one vendor's own spend shares a unit.
 *
 * There is always at least one invoice here: `loadVendor` returns null when
 * this vendor has none in the range, and the page 404s on that. So an empty
 * `weekly` is never "no delivery" — it is invoices whose `invoiceDate` the
 * extractor never read, which have a spend but no week to sit in. The meta
 * said "no delivery in the range" for that case, which was the one thing it
 * could not mean.
 */
function spendOf(d: Loaded): VendorSpend {
  return {
    chart: {
      type: "bars",
      h: 148,
      zero: true,
      labels: d.weekly.map((w) => shortDay(w.week)),
      series: [
        {
          name: "Spend",
          color: "var(--ink)",
          data: d.weekly.map((w) => w.spend),
        },
      ],
      alt: "Spend by week",
    },
    meta:
      d.weekly.length === 0
        ? "no invoice has a date"
        : `${count(d.weekly.length)} ${d.weekly.length === 1 ? "week" : "weeks"}`,
    // The Invoices page's own point, and it applies harder to one vendor: a
    // week with no bar is a week they did not deliver in, which for a vendor
    // on a three-day cadence is a real gap rather than a rounding artefact.
    note:
      d.weekly.length === 0
        ? `We could not read a date on ${d.invoices.length === 1 ? "this invoice" : `any of these ${plural(d.invoices.length, "invoice")}`}, ` +
          `so there is no week to put the money in. The figures above still count it.`
        : `One bar for each week they delivered. A missing week had no delivery.`,
  }
}

const standing = (i: InvoiceRow) => invoiceStanding({ status: i.status, gap: i.gap !== null, isReturn: i.isReturn })

/** The invoice list, with the reconciliation state the Invoices page computes. */
function invoicesOf(d: Loaded): VendorInvoices {
  const shown = d.invoices.slice(0, INVOICE_ROWS)

  return {
    rows: shown.map((i) => ({
      key: i.id,
      href: `/dashboard/invoices/${i.id}`,
      cells: {
        invoice: i.number,
        date: i.date ? shortDay(i.date) : "—",
        total: money(i.total, { cents: true }),
        lines: i.lines === 0 ? { v: "none", cls: "hot" } : count(i.lines),
        reconciles:
          i.gap === null
            ? "✓"
            : { v: `${i.gap > 0 ? "+" : "−"}${money(Math.abs(i.gap), { cents: true })}`, cls: "hot" },
        status: standing(i).word,
        // Not a column: the colour of the word.
        tone: standing(i).tone,
      },
    })),
    phoneRows: d.invoices.slice(0, PHONE_ROWS).map((i) => ({
      key: i.id,
      href: `/dashboard/invoices/${i.id}`,
      title: i.number,
      detail: `${i.date ? shortDay(i.date) : "no date"} · ${plural(i.lines, "line")}`,
      value: money(i.total, { cents: true }),
      note: i.gap === null ? "adds up" : `off by ${money(Math.abs(i.gap), { cents: true })}`,
      noteTone: i.gap === null ? "up" : "down",
    })),
    meta: `${count(d.invoices.length)} · ${count(shown.length)} shown`,
    phoneMeta: `${count(d.invoices.length)} · ${count(Math.min(PHONE_ROWS, d.invoices.length))} shown`,
    note:
      d.broken === 0
        ? `Every invoice adds up: the lines come to the total they printed.`
        : `${count(d.broken)} ${d.broken === 1 ? "invoice does" : "invoices do"} not add up. ` +
          `We misread a line. The vendor's own total is right, and it is the one we use.`,
  }
}

/**
 * The basket against every other vendor.
 *
 * Compared per recipe unit, never on the price a bill prints: Vitco's fry
 * shortening at $71.85 a case against Sysco's $45.55 may only be a bigger
 * case. The conversion is the one booked costs use (`billReading`), and a line
 * it can't convert gets no verdict. The rival is whichever vendor is cheapest.
 */
function basketOf(d: Loaded): VendorBasket {
  const shown = d.basket.slice(0, BASKET_ROWS)
  const dearer = d.basket.filter((b) => (b.gapPct ?? 0) >= GAP_PCT).length
  const unknown = d.basket.filter((b) => b.gapPct === null).length

  return {
    rows: shown.map((b) => ({
      key: b.ingredientId,
      href: `/dashboard/ingredients/${b.ingredientId}`,
      cells: {
        item: plainName(b.ingredient),
        mine: b.mine,
        best: b.best.price,
        who: b.best.vendor,
        gap:
          b.gapPct === null
            ? "—"
            : Math.abs(b.gapPct) < GAP_PCT
              ? "same"
              : {
                  v: `${b.gapPct > 0 ? "+" : "−"}${roughPct(b.gapPct / 100)}`,
                  cls: b.gapPct > 0 ? "hot" : "",
                },
      },
    })),
    meta:
      d.basket.length === 0
        ? "nothing bought from two vendors"
        : `${count(d.basket.length)} also bought elsewhere`,
    note:
      d.basket.length === 0
        ? d.ingredients === 0
          ? `None of their lines are matched to an ingredient yet, so there is nothing to compare.`
          : `You buy ${d.ingredients === 1 ? "the 1 item" : `all ${count(d.ingredients)} items`} they sell you only from them, ` +
            `so there is no other price to compare.`
        : `Each price is for the same amount, from the newest bill, against the cheapest other vendor. ` +
          (dearer > 0 ? `${plural(dearer, "item")} ${dearer === 1 ? "costs" : "cost"} more here.` : `Nothing costs more here.`) +
          (unknown > 0
            ? ` ${count(unknown)} can't be compared, because a bill does not say how much is in the case.`
            : ""),
  }
}

/**
 * The vendor's display name, for the masthead and the breadcrumb — and a
 * check that it exists at all.
 *
 * Unlike the other detail routes there is no row to look up: a vendor is a
 * normalized string, so "does this vendor exist" is "did any invoice fold to
 * this name". Answered with one `DISTINCT vendorName` read rather than by
 * loading the sections.
 */
export async function getVendorName(
  vendor: string,
  accountId: string,
): Promise<{ name: string } | null> {
  const distinctRows = await prisma.invoice.findMany({
    where: { accountId },
    select: { vendorName: true },
    distinct: ["vendorName"],
  })
  const key = vendorMatchKey(vendor)
  const spellings = distinctRows.map((r) => r.vendorName).filter((n) => vendorMatchKey(n) === key)
  if (spellings.length === 0) return null
  if (spellings.length === 1) return { name: normalizeVendorName(spellings[0]) }

  // More than one raw casing folds to this vendor — exactly the case the
  // identity-key switch in `adapters/vendors` exists for. That page's row
  // picks the spelling on the MOST invoices via `displayName`; this counts
  // the same way and hands the same function the same shape of input, so a
  // link written against any casing titles the page the way the list linked
  // it — rather than an unordered `distinct` read picking an arbitrary one.
  const counts = await prisma.invoice.groupBy({
    by: ["vendorName"],
    where: { accountId, vendorName: { in: spellings } },
    _count: { vendorName: true },
  })
  const bySpelling = new Map(spellings.map((s) => [s, 0]))
  for (const c of counts) bySpelling.set(c.vendorName, c._count.vendorName)
  return { name: displayName(bySpelling) }
}

/* -- assembly --------------------------------------------------------- */

export function getVendorSectionPromises(input: VendorInput): StreamedSections<VendorSections> {
  const dataP = classify(() => loadVendor(input), {
    retryAction: "retryVendor",
    isEmpty: (d) => d === null,
    // These three pages are about what was BOUGHT, and buying happens every few
    // days — this page's own strip prints "delivers every 2.0d". Empty here is
    // a window shorter than the delivery cadence, not a filter that matched
    // nothing, and this page has no filters to widen. See `EmptyReason`.
    emptyReason: "no_delivery",
  })

  const s = <T,>(f: (d: Loaded) => T) =>
    guardSection(
      dataP.then((sd) => mapReady(sd, (d) => f(d as Loaded))),
      "retryVendor",
    )

  return {
    head: s(headOf),
    spend: s(spendOf),
    invoices: s(invoicesOf),
    basket: s(basketOf),
  }
}

