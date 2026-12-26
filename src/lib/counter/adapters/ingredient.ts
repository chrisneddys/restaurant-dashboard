import { businessQueryDate } from "@/lib/counter/business-date"
import { getScopedStores } from "@/lib/account-stores"
import type { PricedReading } from "@/lib/counter/price-move"
import { median } from "@/lib/counter/median"
import {
  WEEKS,
  loadIngredientCatalog,
  loadIngredientFigures,
  loadIngredientSold,
  prefetchIngredientCatalog,
  readIngredientRow,
  type DeliveryLineRow,
  type SkuRow,
} from "@/lib/counter/adapters/ingredient-reads"
import {
  MS_PER_DAY,
  convertDelivered,
  sumDeliveries,
  type IngredientPack,
  convertQty,
} from "@/lib/inventory/usage-math"
import {
  count,
  money,
  pct,
  plural,
  pluralWord,
  unitCost,
} from "@/lib/counter/format"
import { qtyWords, type DisplayUnit } from "@/lib/counter/inventory-plain"
import { amountWords, boughtWords, caseNote, priceSlash, priceWords, recipeUnitWords } from "@/lib/counter/shown-unit"
import { loadPacks } from "@/lib/counter/adapters/shown-units"
import { billPrice, billQty, packWords } from "@/lib/counter/bill-line"
import { plainUnits, unitWord } from "@/lib/counter/bill-units"
import { plainName } from "@/lib/counter/plain-names"
import { canonicalizeUnit } from "@/lib/unit-conversion"
import { invoiceHref } from "@/lib/counter/links"
import { normalizeVendorName } from "@/lib/vendor-normalize"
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
 * One ingredient — `P.ingredient` (`docs/counter/counter-prototype.html:7020`).
 *
 * "Price history, the SKUs that match it, and everything it touches."
 *
 * Measured before it was written:
 * `docs/counter/measurements/2026-08-28-ingredient.md`. **The route has never
 * existed** — the Ingredients catalogue and the Inventory adapter have both
 * been emitting `/dashboard/ingredients/{id}` on every row into a 404.
 *
 * Two of the prototype's five strip cells and one of its table columns have no
 * data behind them here, and its whole narrative runs the wrong way. Each is
 * argued at the function it changed.
 *
 * Two sections are ours rather than the prototype's — `deliveriesOf` (when it
 * last arrived and how much of it did) and `costOf` (the one number on this
 * page the owner can be right about and we can be wrong). Both are argued at
 * the function, and both add landmarks `e2e/fidelity/manifest.ts` has to
 * account for; only `costOf`'s are written there so far.
 */

/** Series before the rest is dropped — one per vendor, biggest first. */
const SERIES = 3
/** Rows on the phone's list. */
const PHONE_ROWS = 3
/** A move smaller than this reads "flat". */
const FLAT_PCT = 2
/**
 * A SKU nobody has bought in more than this many days is marked on the
 * matched-SKU table, and the note under it says "six months".
 *
 * 183 and not 180, so the copy is true of every row it marks: six calendar
 * months is 181 to 184 days depending on which six, and a threshold of 180
 * would mark a row at 181 days that has not yet been six months anywhere on
 * the calendar. The mark is a claim about the row, so it takes the longer
 * reading of the phrase rather than the shorter one.
 */
const SKU_STALE_DAYS = 183

export interface IngredientHead {
  title: string
  /** The bill's own words for it: finds the photo. */
  invoiceName: string
  sub: string
  cells: FigureProps[]
  phoneCells: FigureProps[]
}

export interface IngredientPrices {
  chart: ChartSpec
  phoneChart: ChartSpec
  meta: string
  note: string
}

export interface IngredientSkus {
  rows: Row[]
  meta: string
  note: string
}

export interface IngredientUsedIn {
  rows: Row[]
  phoneRows: MListRow[]
  meta: string
  note: string
}

/** When this ingredient last arrived, and how much of it did. */
export interface IngredientDeliveries {
  rows: Row[]
  phoneRows: MListRow[]
  meta: string
  note: string
}

/**
 * What the page can CHANGE about this ingredient, as opposed to what it
 * reports. See `costOf` for why an owner needs it.
 */
export interface IngredientCost {
  ingredientId: string
  /** `costPerRecipeUnit` — the number every recipe on the account multiplies. */
  costNow: number | null
  /** "invoice" / "manual" / null. Named in the note so the owner knows whose figure they are overwriting. */
  costSource: string | null
  /** The unit `costNow` is per. Editable: half of all bad costs are a good number against the wrong unit. */
  recipeUnit: string | null
  /** What the price box asks about: one bottle, one sleeve. Null with no recipe unit. */
  priced: { one: string; per: number } | null
  /** When true, invoice sync stops overwriting this cost. */
  costLocked: boolean
  meta: string
  note: string
}

export interface IngredientSections {
  head: SectionData<IngredientHead>
  prices: SectionData<IngredientPrices>
  deliveries: SectionData<IngredientDeliveries>
  skus: SectionData<IngredientSkus>
  usedIn: SectionData<IngredientUsedIn>
  cost: SectionData<IngredientCost>
}

interface IngredientInput {
  ingredientId: string
  storeId: string | null
  accountId: string
  range: DateRange
  today: Date
}

/* -- loading ---------------------------------------------------------- */

interface UseRow {
  recipeId: string
  recipe: string
  quantity: number
  unit: string
  lineCost: number | null
  sold: number
}

interface Loaded {
  id: string
  name: string
  recipeUnit: string | null
  /** The unit the page prints; null with no recipe unit. */
  shown: DisplayUnit | null
  /** The box it comes in, when its size is known. */
  box: DisplayUnit | null
  category: string | null
  costNow: number | null
  costSource: string | null
  costLocked: boolean
  vendors: number
  spendRange: number
  spendShare: number | null
  readings: PricedReading[]
  /** Percent, latest vs trailing 120-day median — `@/lib/counter/price-move`. */
  move: number | null
  /** Latest − baseline, per recipe unit, from the same function. */
  perUnitMove: number | null
  skus: SkuRow[]
  uses: UseRow[]
  deliveries: DeliveryLineRow[]
  /** The pack definition `convertDelivered` needs to turn a case into a recipe unit. */
  pack: IngredientPack
  /** Today's business date, for "how long since" arithmetic against `@db.Date` values. */
  asOf: Date
  rangeLabel: string
}

/**
 * Every read in one wave, each saved under the version it may be keyed on —
 * see `./ingredient-reads` for the table of tables, writers and versions.
 * The row is the masthead's own read (one per request), and the catalog was
 * started by `getIngredientName`; the only step before the wave is the
 * account's store list, which the shell has already read this request.
 */
async function loadIngredient(input: IngredientInput): Promise<Loaded | null> {
  const { ingredientId, accountId, storeId, range, today } = input
  const { startDate, endDate } = toQueryBounds(range)

  const storeIdsP = getScopedStores(accountId, storeId ?? null).then((stores) => stores.map((s) => s.id))

  const [ing, catalog, figures, sold, packOf] = await Promise.all([
    readIngredientRow(accountId, ingredientId),
    loadIngredientCatalog(accountId, ingredientId, today),
    storeIdsP.then((storeIds) =>
      loadIngredientFigures({
        accountId,
        ingredientId,
        storeIds: storeId ? storeIds : null,
        today,
        startDate,
        endDate,
      }),
    ),
    // Sold volume per recipe, over the reader's range.
    storeIdsP.then((storeIds) => loadIngredientSold({ accountId, ingredientId, storeIds, startDate, endDate })),
    loadPacks(accountId),
  ])
  if (!ing) return null

  const soldById = new Map(sold.map((s) => [s.rid, s.qty]))
  const spend = figures.spend
  const pack = ing.recipeUnit ? packOf({ id: ing.id, name: ing.name, recipeUnit: ing.recipeUnit }) : null

  return {
    id: ing.id,
    name: ing.name,
    recipeUnit: ing.recipeUnit,
    shown: pack?.unit ?? null,
    box: pack?.box ?? null,
    category: ing.category,
    costNow: ing.costPerRecipeUnit,
    costSource: ing.costSource,
    costLocked: ing.costLocked,
    vendors: catalog.vendors,
    spendRange: spend?.mine ?? 0,
    spendShare: (spend?.all ?? 0) > 0 ? ((spend?.mine ?? 0) / (spend?.all ?? 1)) * 100 : null,
    readings: figures.readings,
    move: figures.move,
    perUnitMove: figures.perUnitMove,
    skus: catalog.skus,
    uses: catalog.uses
      .map((u) => ({ ...u, sold: soldById.get(u.recipeId) ?? 0 }))
      .sort((a, b) => b.sold - a.sold),
    deliveries: catalog.deliveries,
    pack: {
      caseUnit: ing.caseUnit,
      recipeUnitsPerCase: ing.recipeUnitsPerCase,
      innerPackUnit: ing.innerPackUnit,
      innerPacksPerCase: ing.innerPacksPerCase,
    },
    asOf: businessQueryDate(today),
    rangeLabel: rangeLabel(range, "custom"),
  }
}

/* -- helpers ---------------------------------------------------------- */

const D = (iso: string) =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  })

/**
 * A `@db.Date` value as a day, carrying its YEAR only when that year is not
 * the one the page is being read in.
 *
 * `D` above is for the price chart's axis, where every label is inside the
 * same eight weeks and a year on each would be noise. These two lists are not:
 * the whole point of "last seen" is that a SKU can be fourteen months old, and
 * "Jul 1" with no year on a row that is really July of last year is the exact
 * misreading the column exists to remove.
 */
const day = (d: Date, asOf: Date): string => {
  const iso = d.toISOString().slice(0, 10)
  const sameYear = iso.slice(0, 4) === asOf.toISOString().slice(0, 4)
  return new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    ...(sameYear ? {} : { year: "numeric" }),
    timeZone: "UTC",
  })
}

/** Whole days between two `@db.Date` values, both of which are UTC midnight. */
const daysBetween = (from: Date, to: Date): number =>
  Math.round((to.getTime() - from.getTime()) / MS_PER_DAY)

const moveText = (m: number | null) =>
  m === null
    ? "no earlier price"
    : Math.abs(m) < FLAT_PCT
      ? "about the same"
      : `${m > 0 ? "▲" : "▼"} ${Math.abs(m).toFixed(0)}%`

/**
 * True when the invoice's product name disagrees with the canonical's about
 * something that is not spelling.
 *
 * Only fat ratios and a handful of qualifiers, because a general "do these
 * names agree" is a matching problem and this is a glyph on a table. `73/27`
 * against `75/25` is a different blend; `Halal` against a canonical that does
 * not say so is a different product line. Both are legitimate substitutions a
 * buyer may have made on purpose — the mark says "this row is not the thing
 * the canonical is named after", not "this is wrong".
 */
export function disagrees(product: string, canonical: string): boolean {
  // A fat ratio both names state, differently. 73/27 against 75/25 is a
  // different blend of the same meat.
  const ratio = (s: string) => s.match(/\b(\d{2})\s*\/\s*(\d{2})\b/)?.[0]?.replace(/\s/g, "")
  const a = ratio(product)
  const b = ratio(canonical)
  if (a && b && a !== b) return true

  // Descriptors that cannot both be true of one product. Each group is
  // checked only when BOTH names commit to a value in it, so a canonical that
  // simply does not mention colour never flags anything.
  for (const group of EXCLUSIVE) {
    const inProduct = group.find((w) => w.test(product))
    const inCanonical = group.find((w) => w.test(canonical))
    if (inProduct && inCanonical && inProduct !== inCanonical) return true
  }

  // A qualifier one name carries and the other does not.
  const halal = /\bhalal\b/i
  return halal.test(product) !== halal.test(canonical)
}

/**
 * Descriptor groups whose members are mutually exclusive.
 *
 * Deliberately short. This is a glyph on a table, not a matcher — the job is
 * to catch a row that is visibly not the thing the canonical is named after,
 * and to stay quiet otherwise. It found `CAN LINER 22X14X58 1.5 MIL CLR
 * 55GAL` billing against `can liner 40 x 46 1.5 mil black roll`: a clear
 * 55-gallon liner against a black 40x46 one, which is the can-liner
 * name-splitting problem showing up inside the catalogue rather than in the
 * unmatched queue.
 *
 * It does NOT catch a size that differs with no colour word to go on, and it
 * is not trying to. A general "are these the same product" belongs to the
 * matcher, where a wrong answer costs a mis-booked cost rather than a glyph.
 */
const EXCLUSIVE: RegExp[][] = [
  [/\bblack\b|\bblk\b/i, /\bclear\b|\bclr\b/i, /\bwhite\b|\bwht\b/i],
  [/\bfrozen\b|\bfrz\b/i, /\bfresh\b/i],
]

/** "500 ml", "160 slices", "20 leaves": recipe units, said as a recipe says them. */
const recipeWords = (qty: number, d: Pick<Loaded, "name" | "recipeUnit">): string => {
  const u = recipeUnitWords({ name: d.name, recipeUnit: d.recipeUnit! })
  return `${qty.toLocaleString("en-US", { maximumFractionDigits: 3 })} ${qty === 1 ? u.one : u.noun}`
}

/** True when a unit is the ingredient's own recipe unit, however it is spelled. */
const isRecipeUnit = (unit: string, recipeUnit: string | null): boolean => {
  if (!recipeUnit) return false
  const key = (u: string) => canonicalizeUnit(u) ?? u.trim().toLowerCase()
  return key(unit) === key(recipeUnit)
}

/**
 * A recipe line's amount. A line that uses whole shown units says so ("1
 * bottle"); a smaller measure stays the recipe's own ("1 slice", "2.5 fl oz").
 */
function useWords(u: UseRow, d: Loaded): string {
  const raw = isRecipeUnit(u.unit, d.recipeUnit) ? recipeWords(u.quantity, d) : plainUnits(`${u.quantity} ${u.unit.toLowerCase()}`)
  if (!d.shown || d.shown.per === 1 || !d.recipeUnit) return raw
  const inRecipeUnit = convertQty(u.quantity, u.unit, d.recipeUnit)
  if (inRecipeUnit === null) return raw
  const n = inRecipeUnit / d.shown.per
  return n >= 1 && Math.abs(n - Math.round(n)) < 0.01 ? qtyWords(Math.round(n), d.shown) : raw
}

/* -- sections --------------------------------------------------------- */

/**
 * The strip. `Vendors` counts NORMALIZED names: the lines carry `Premier
 * Meats & Crystal Bay`, `Premier Meats` and `Sysco Los Angeles, Inc.`, which
 * is three strings and two suppliers.
 */
function headOf(d: Loaded): IngredientHead {
  const priceCell: FigureProps = {
    label: "Price now",
    value:
      d.costNow === null
        ? "—"
        : d.shown
          ? priceSlash(d.costNow, d.shown)
          : `${unitCost(d.costNow)} / unit`,
    delta: d.move === null ? "no earlier price" : `${moveText(d.move)} against your usual price`,
    // A price RISE is the bad one — this is what the restaurant pays.
    deltaTone: d.move === null ? "is-flat" : d.move > FLAT_PCT ? "is-down" : "is-flat",
  }
  const spendCell: FigureProps = {
    label: "Spend",
    value: money(d.spendRange),
    delta: d.rangeLabel,
    deltaTone: "is-flat",
  }
  const name = plainName(d.name)
  const boxed = d.shown ? caseNote(d.shown, d.box) : null

  return {
    title: name,
    invoiceName: d.name,
    sub: [
      d.shown === null
        ? "No unit set yet"
        : d.shown.per === 1
          ? `Priced by the ${d.shown.one}`
          : `One ${d.shown.one} is ${recipeWords(d.shown.per, d)}`,
      boxed && d.costNow !== null ? `${boxed}, ${priceWords(d.costNow, d.box!)}` : boxed,
      d.category,
      name.toLowerCase() === d.name.trim().toLowerCase() ? null : `On bills: ${d.name}`,
    ]
      .filter(Boolean)
      .join(" · "),
    cells: [
      priceCell,
      {
        label: "Vendors",
        value: count(d.vendors),
        delta: [...new Set(d.skus.map((s) => s.vendor))].slice(0, 2).join(", ") || "none",
        deltaTone: "is-flat",
      },
      {
        label: "In recipes",
        value: count(d.uses.length),
        delta:
          d.spendShare === null
            ? d.rangeLabel
            : `${pct(d.spendShare, { scaled: true })} of food spend`,
        deltaTone: d.uses.length === 0 ? "is-down" : "is-flat",
      },
      spendCell,
    ],
    phoneCells: [priceCell, spendCell],
  }
}

/** The Monday of a delivery's week. */
const weekOf = (at: Date): string => {
  const t = new Date(at)
  t.setUTCDate(t.getUTCDate() - ((t.getUTCDay() + 6) % 7))
  return t.toISOString().slice(0, 10)
}

/**
 * Price history, one series per NORMALIZED vendor: weekly medians of the same
 * priced deliveries the move is measured on, in the unit the headline prints.
 * It used to draw the bill's raw price, so a case that changed size drew a
 * price move that never happened.
 */
function pricesOf(d: Loaded): IngredientPrices {
  const per = d.shown?.per ?? 1
  const first = new Date(`${weekOf(d.asOf)}T00:00:00Z`).getTime() - (WEEKS - 1) * 7 * MS_PER_DAY
  const readings = d.readings.filter((r) => r.at.getTime() >= first)
  const weeks = [...new Set(readings.map((r) => weekOf(r.at)))].sort()
  const costs = new Map<string, Map<string, number[]>>()
  for (const r of readings) {
    const vendor = normalizeVendorName(r.vendor ?? "")
    const m = costs.get(vendor) ?? new Map<string, number[]>()
    m.set(weekOf(r.at), [...(m.get(weekOf(r.at)) ?? []), r.cost * per])
    costs.set(vendor, m)
  }
  const byVendor = new Map([...costs].map(([v, m]) => [v, new Map([...m].map(([w, c]) => [w, median(c)!]))]))
  const ranked = [...byVendor.entries()].sort((a, b) => b[1].size - a[1].size).slice(0, SERIES)

  const COLOURS = ["var(--bad)", "var(--ink-3)", "var(--signal)"]
  const build = (h: number, ticks: boolean): ChartSpec => ({
    type: "line",
    h,
    ticks,
    legend: ranked.length > 1,
    labels: weeks.map(D),
    series: ranked.map(([vendor, series], i) => ({
      name: vendor,
      color: COLOURS[i % COLOURS.length],
      // A week with no delivery from this vendor is a GAP. Carrying the last
      // price forward would draw a flat line through weeks nobody bought in
      // and make a two-delivery vendor look like a standing quote.
      data: weeks.map((w) => series.get(w) ?? null),
      fill: i === 0,
    })),
    alt: `Price of one ${d.shown?.one ?? "unit"} by week and vendor`,
  })

  const thin = ranked.filter(([, s]) => s.size < 2).map(([v]) => v)

  return {
    chart: build(158, true),
    phoneChart: build(112, false),
    meta:
      weeks.length === 0
        ? `nothing to draw in ${count(WEEKS)} weeks`
        : `${d.shown ? `for one ${d.shown.one} · ` : ""}${plural(weeks.length, "week")} · ${plural(ranked.length, "vendor")}`,
    note:
      weeks.length === 0
        ? `A line needs at least three priced deliveries, with one in the last ${count(WEEKS)} weeks.`
        : thin.length === 0
          ? "Each point is the middle price that week."
          : `Each point is the middle price that week. ${thin.join(", ")} ${thin.length === 1 ? "has" : "have"} only one, so there is no line to draw yet.`,
  }
}

/**
 * Matched SKUs, and the column the prototype invents.
 *
 * `P.ingredient`'s last column is `Confidence`, showing `Confirmed`,
 * `Confirmed`, `72%`. **`IngredientSkuMatch` has no confidence column** — a
 * row exists because a person confirmed it, and all 73 of this account's rows
 * are confirmed. A column reading "Confirmed" every time is not a column.
 *
 * What is worth a column is what the invoice actually said. Four distinct
 * `(vendor, sku)` pairs bill against a canonical named **73/27 Creekstone**,
 * and two of them are not that: one is the **halal** line, one is a Sysco
 * **75/25** chub. Both may be deliberate substitutions. Neither is announced
 * anywhere in the product, and both price into every recipe that uses this
 * ingredient — so the row prints the invoice's own product name and marks the
 * ones that disagree with the canonical.
 *
 * ## `Last seen`, and why a list of codes without one is half a list
 *
 * This table's job is to say what an owner is actually buying this ingredient
 * as. Every other column describes a code — its pack, its conversion, its last
 * price, how many lines carry it — and none of them said whether the code is
 * still one in use. A part number last billed fourteen months ago sat here
 * looking exactly like one on this week's invoice, with a "last price" beside
 * it that reads as a current quote.
 *
 * `MAX("Invoice"."invoiceDate")` per (vendor, SKU) is the whole answer, and it
 * was one aggregate away in the query this table was already built from.
 *
 * Undated lines are NOT stale. `Invoice.invoiceDate` is nullable, so a SKU
 * whose every line is undated folds to null — "we do not know when" is a
 * different finding from "not for six months", and it renders as an em dash
 * rather than being counted as the second.
 */
function skusOf(d: Loaded): IngredientSkus {
  const odd = d.skus.filter((s) => disagrees(s.product, d.name))
  const usedInCount = d.uses.length
  const isStale = (s: SkuRow) =>
    s.lastSeen !== null && daysBetween(s.lastSeen, d.asOf) > SKU_STALE_DAYS
  const stale = d.skus.filter(isStale)

  return {
    rows: d.skus.map((s) => ({
      key: `${s.vendor}:${s.sku ?? "none"}`,
      cells: {
        vendor: s.vendor,
        product: disagrees(s.product, d.name) ? { v: s.product, cls: "hot" } : s.product,
        pack:
          packWords(s.packSize, s.unitSize, s.unitSizeUom) ?? "—",
        conversion:
          s.conversion === null
            ? { v: "not known", cls: "hot" }
            : s.fromUnit === s.toUnit
              ? "as billed"
              : `1 ${unitWord(s.fromUnit)} = ${
                  s.toUnit && isRecipeUnit(s.toUnit, d.recipeUnit)
                    ? recipeWords(s.conversion, d)
                    : plainUnits(`${s.conversion} ${(s.toUnit ?? "").toLowerCase()}`)
                }`,
        price: s.lastPrice === null ? "—" : billPrice(s.lastPrice, s.lineUnit),
        seen:
          s.lastSeen === null
            ? "—"
            : isStale(s)
              ? { v: day(s.lastSeen, d.asOf), cls: "hot" }
              : day(s.lastSeen, d.asOf),
        lines: count(s.lines),
      },
    })),
    meta: plural(d.skus.length, "product"),
    note:
      (odd.length === 0
        ? `Every bill for this names the same product.`
        : `${count(odd.length)} of these ${pluralWord(odd.length, "looks", "look")} like a different product: ` +
          `${odd.map((s) => s.product).join(", ")}. ${pluralWord(odd.length, "Its price is", "Their prices are")} part of what this costs` +
          `${usedInCount > 0 ? " in every recipe that uses it" : ""}. That may be on purpose.`) +
      (stale.length === 0
        ? ``
        : ` ${count(stale.length)} of these ${pluralWord(stale.length, "has", "have")} not been ` +
          `billed in six months, so ${pluralWord(stale.length, "its price is", "their prices are")} old.`),
  }
}

/**
 * Used in — and the column the prototype can only phrase as a loss.
 *
 * Its last column is `Cost of the rise`, and its narrative throughout is beef
 * getting more expensive. This ingredient's weekly medians ran $4.61 to $4.39
 * over eight weeks: it got **cheaper**. So the column is signed and named for
 * the move rather than the direction, and it reports about $3,400 that did not
 * have to be spent. A page that can only say "lost" cannot report the good
 * half of its own data.
 */
function usedInOf(d: Loaded): IngredientUsedIn {
  // Δ per recipe unit straight from the shared move — latest minus baseline,
  // both normalised. This used to apply a RAW-unit-price percentage to the
  // normalised cost, which is two different prices multiplied together.
  const perUnitMove = d.perUnitMove

  const impactOf = (u: UseRow): number | null => {
    if (perUnitMove === null || u.lineCost === null || d.costNow === null || d.costNow === 0) {
      return null
    }
    // The line's own quantity, expressed in the cost unit, is `lineCost /
    // costNow` — no second unit conversion, so this cannot disagree with the
    // walk that produced the line cost.
    return (u.lineCost / d.costNow) * perUnitMove * u.sold
  }

  const impacts = d.uses.map(impactOf).filter((v): v is number => v !== null)
  const total = impacts.reduce((t, v) => t + v, 0)

  const moveCell = (u: UseRow) => {
    const v = impactOf(u)
    if (v === null || Math.abs(v) < 1) return "—"
    return { v: `${v > 0 ? "+" : "−"}${money(Math.abs(v))}`, cls: v > 0 ? "hot" : "" }
  }

  return {
    rows: d.uses.map((u) => ({
      key: u.recipeId,
      href: `/dashboard/recipes/${u.recipeId}`,
      cells: {
        recipe: u.recipe,
        qty: useWords(u, d),
        cost: u.lineCost === null ? { v: "—", cls: "hot" } : unitCost(u.lineCost),
        sold: u.sold === 0 ? { v: "none", cls: "hot" } : count(u.sold),
        move: moveCell(u),
      },
    })),
    phoneRows: d.uses.slice(0, PHONE_ROWS).map((u) => ({
      key: u.recipeId,
      href: `/dashboard/recipes/${u.recipeId}`,
      title: u.recipe,
      detail: `${useWords(u, d)} · ${u.sold === 0 ? "none sold" : `${count(u.sold)} sold`}`,
      value: u.lineCost === null ? "—" : unitCost(u.lineCost),
    })),
    meta:
      d.uses.length === 0
        ? "no recipe"
        : `${count(d.uses.length)} ${d.uses.length === 1 ? "recipe" : "recipes"}`,
    note:
      d.uses.length === 0
        ? `No recipe uses this, so the ${money(d.spendRange)} spent on it is in no dish's cost.`
        : Math.abs(total) < 1
          ? `The price is close to usual, so these recipes cost about the same.`
          : `At the new price, what sold in ${d.rangeLabel} cost about ${money(Math.abs(total))} ` +
            `${total > 0 ? "more" : "less"} than at your usual price (${moveText(d.move)}).`,
  }
}

/**
 * WHEN IT LAST ARRIVED, AND HOW MUCH OF IT DID.
 *
 * The page could say what this ingredient costs and not when any of it turned
 * up. `InvoiceLineItem` joined to `Invoice` has carried both all along — the
 * date, the vendor, the quantity, the unit it was billed in and what the line
 * came to — and an owner standing in a walk-in asking "am I about to run out"
 * had a price chart and a list of part numbers instead.
 *
 * ## The total is honest about what it leaves out, because it has to be
 *
 * Invoices are written in cases and recipes are written in pounds and eaches.
 * `convertDelivered` (`@/lib/inventory/usage-math`) is the one function that
 * bridges the two, through the ingredient's own pack definition first and
 * dimensional conversion second, and it returns null when neither applies —
 * at which point `sumDeliveries` DROPS the line. That is not a rare edge: its
 * own docblock measures `recipeUnitsPerCase` as set on 61 of this account's 76
 * ingredients, so on the rest every case-billed arrival falls out of the sum.
 *
 * A dropped line makes the total an UNDER-count with no way to say by how
 * much, so the note names the count of them and says so outright, rather than
 * printing a figure that looks like a measurement of everything that arrived.
 *
 * The total comes from `sumDeliveries` — the same function the inventory walk
 * sums with, so this page and that one cannot disagree about what a case
 * converts to. The dropped COUNT is not something it returns (it reports
 * `partial` as a boolean), so the same lines are walked once more through the
 * same `convertDelivered` to count them; the two agree by construction,
 * because there is only one conversion.
 *
 * ## An ingredient with no recipe unit gets no total at all
 *
 * `recipeUnit` is nullable, and with it null nothing converts — the arithmetic
 * still produces 0, and 0 is a measurement. So that case claims nothing and
 * points at the form below, which is where a recipe unit is set.
 */
function deliveriesOf(d: Loaded): IngredientDeliveries {
  const unit = d.recipeUnit
  const lines = d.deliveries
  const converted = lines.map((l) =>
    unit === null || l.misread ? null : convertDelivered(l.quantity, l.unit ?? unit, unit, d.pack),
  )
  const dropped = converted.filter((q) => q === null).length
  const total =
    unit === null
      ? null
      : sumDeliveries(
          lines.map((l) => ({ quantity: l.quantity, unit: l.unit, misread: l.misread })),
          unit,
          d.pack,
        ).deliveriesQty
  // A negative quantity is a credit, not an arrival. It is left on the list
  // and named, rather than filtered out: a reader who sees six lines here and
  // seven on the invoice list would have no way to find the difference.
  const credits = lines.filter((l) => l.quantity < 0).length
  const sinceLast = lines.length === 0 ? null : daysBetween(lines[0].date, d.asOf)
  // Nothing converted at all. The arithmetic still yields 0, and 0 here is the
  // em-dash case rather than a measurement — so this branch claims no total.
  const allDropped = lines.length > 0 && dropped === lines.length

  const qtyText = (i: number) =>
    converted[i] === null || d.shown === null ? null : boughtWords(converted[i], d.shown, d.box)
  const billed = (l: DeliveryLineRow) => billQty(l.quantity, l.unit)

  return {
    rows: lines.map((l, i) => ({
      key: l.id,
      href: invoiceHref(l.invoiceId),
      cells: {
        date: day(l.date, d.asOf),
        vendor: l.vendor,
        qty: billed(l),
        // `hot` on the ones that did not convert, because those are exactly
        // the lines the total below leaves out.
        recipeQty: qtyText(i) ?? { v: "—", cls: "hot" },
        value: money(l.value),
      },
    })),
    // The phone's value column is the CONVERTED quantity or an em dash — never
    // the line's dollar value as a substitute. A column that is a quantity on
    // two rows and a price on the third is not a column, and the em dash is
    // this system's word for "not there", which is exactly what a quantity
    // that would not convert is.
    phoneRows: lines.slice(0, PHONE_ROWS).map((l, i) => ({
      key: l.id,
      href: invoiceHref(l.invoiceId),
      title: day(l.date, d.asOf),
      detail: `${l.vendor} · ${billed(l)}`,
      value: qtyText(i) ?? "—",
    })),
    meta:
      sinceLast === null
        ? `never delivered`
        : `${
            // A future-dated invoice is a real thing an owner can be looking
            // at, and "−2 days ago" is not a sentence. It gets its date.
            sinceLast < 0
              ? `dated ${day(lines[0].date, d.asOf)}`
              : sinceLast === 0
                ? "delivered today"
                : sinceLast === 1
                  ? "delivered yesterday"
                  : `${plural(sinceLast, "day")} ago`
          } · ${plural(lines.length, "delivery", "deliveries")}`,
    note:
      lines.length === 0
        ? `No bill with a date on it has this yet.`
        : (unit === null
            ? `This has no recipe unit yet, so these can't be added up. Set it under What it costs.`
            : allDropped
              ? `We can't tell how much ${pluralWord(lines.length, "this delivery", "these deliveries")} came to, because the case size is not known, so there is no total.`
              : `${plural(lines.length, "delivery", "deliveries")}, ` +
                `${boughtWords(total ?? 0, d.shown!, d.box)} in total.` +
                (dropped === 0
                  ? ``
                  : ` ${count(dropped)} of these ${count(lines.length)} ${pluralWord(dropped, "is", "are")} not in that total, ` +
                    `because the case size is not known or the bill was misread. More came in than it says.`)) +
          (credits === 0
            ? ``
            : ` ${count(credits)} of these ${pluralWord(credits, "is", "are")} a credit, not a delivery.`),
  }
}

/**
 * The ingredient's name, for the masthead and the breadcrumb.
 *
 * Same reason as `getRecipeName`: a detail route needs its record's name
 * before the sections resolve, and awaiting the loader to get it would need
 * the `no-awaited-loader` exemption that names only the two order routes.
 */
export async function getIngredientName(
  ingredientId: string,
  accountId: string,
): Promise<{ name: string; invoiceName: string } | null> {
  // The loader reads this same row (one read per request, `readIngredientRow`),
  // and the slow account-wide half of the page starts now rather than after
  // the page has its name.
  prefetchIngredientCatalog(accountId, ingredientId)
  const row = await readIngredientRow(accountId, ingredientId)
  return row ? { name: plainName(row.name), invoiceName: row.name } : null
}

/* -- assembly --------------------------------------------------------- */

export function getIngredientSectionPromises(
  input: IngredientInput,
): StreamedSections<IngredientSections> {
  const dataP = classify(() => loadIngredient(input), {
    retryAction: "retryIngredient",
    isEmpty: (d) => d === null,
    emptyReason: "no_match",
  })

  const s = <T,>(f: (d: Loaded) => T) =>
    guardSection(
      dataP.then((sd) => mapReady(sd, (d) => f(d as Loaded))),
      "retryIngredient",
    )

  return {
    head: s(headOf),
    prices: s(pricesOf),
    deliveries: s(deliveriesOf),
    skus: s(skusOf),
    usedIn: s(usedInOf),
    cost: s(costOf),
  }
}

/**
 * THE ONE FIGURE ON THIS PAGE THE OWNER CAN BE RIGHT ABOUT AND WE CAN BE WRONG.
 *
 * `costPerRecipeUnit` is derived from invoice lines, and the derivation reads
 * pack metadata that vendors write inconsistently. When it mis-parses, the
 * error is not small: a case price read as a unit price inflates $/unit by ten
 * to two hundred times, it propagates into every recipe that uses the
 * ingredient, and from there into COGS and the P&L. That failure is why
 * `selectNonSpikeCostIndex` exists, and it is why one week of this account
 * once read $193k.
 *
 * The guard suppresses the spike in the figures. It does not fix the stored
 * cost, and until now nothing could: the editorial ingredient sheet had this
 * form, the Counter rebuild dropped it, and the owner — the only person who
 * knows what a case of anything actually costs — had no way to say so.
 *
 * Three fields, because a wrong cost is wrong in three different ways:
 *
 *   - **the number** is misread from the invoice,
 *   - **the unit** is right on the invoice and wrong in the recipe (a good
 *     price per case stored as a price per ounce is the same disaster as a bad
 *     price, and is the more common of the two),
 *   - **the source** keeps winning: the next sync re-derives and overwrites
 *     the correction. `costLocked` is the answer to that, and it is on this
 *     panel rather than hidden in an admin screen because the owner who just
 *     typed the right number is the person who needs it.
 *
 * Writing any of this flags the row `costSource = "manual"`, which is
 * deliberate and visible: the note names the current source so nobody
 * overwrites an invoice-derived figure without knowing that is what they are
 * doing.
 */
function costOf(d: Loaded): IngredientCost {
  return {
    ingredientId: d.id,
    costNow: d.costNow,
    costSource: d.costSource,
    recipeUnit: d.recipeUnit,
    costLocked: d.costLocked,
    priced: d.shown ? { one: d.shown.one, per: d.shown.per } : null,
    meta: d.costLocked ? "Locked" : d.costSource === "manual" ? "Typed by you" : d.costNow === null ? "No price yet" : "From your bills",
    note:
      (d.shown && d.shown.per !== 1
        ? `One ${d.shown.one} is ${recipeWords(d.shown.per, d)}` +
          (d.costNow === null ? ". " : `, so recipes use ${priceWords(d.costNow, recipeUnitWords({ name: d.name, recipeUnit: d.recipeUnit! }))}. `)
        : "") +
      (d.costSource === "manual"
        ? d.costLocked
          ? "You typed this price and locked it, so new bills won't change it."
          : "You typed this price. The next bill for it will replace it."
        : d.costNow === null
          ? "There is no price yet, so every recipe with this in it is missing part of its cost."
          : "This comes from your bills. Fix it here if a bill was misread, and lock it so the next bill doesn't change it back."),
  }
}
