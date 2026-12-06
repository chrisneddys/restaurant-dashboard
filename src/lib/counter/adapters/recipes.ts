import { prisma } from "@/lib/prisma"
import { getScopedStores } from "@/lib/account-stores"
import { batchRecipeCosts } from "@/lib/recipe-cost"
import { getItemEconomics, rollUpByRecipe } from "@/lib/counter/item-economics"
import { count, money, pct, plural, unitCost } from "@/lib/counter/format"
import { rangeLabel, toQueryBounds, type DateRange } from "@/lib/counter/date-range"
import {
  awaitSections,
  classify,
  guardSection,
  type StreamedSections,
} from "@/lib/counter/adapters/types"
import { mapReady, type SectionData } from "@/lib/counter/section-data"
import type { FigureProps, MListRow, QueueItem, Row } from "@/components/counter"

/**
 * Recipes — `P.recipes` (`docs/counter/counter-prototype.html:6107`).
 *
 * "Every recipe carries a yield, a cost per serving and a confirmation state."
 *
 * Measured before it was written; the queries and the numbers are in
 * `docs/counter/measurements/2026-08-28-recipes.md`. **Four of the prototype's
 * landmarks have no data behind them on this account**, and the two things
 * that are actually wrong with these recipes are not among the things it looks
 * for. Each departure is restated at the function that makes it.
 *
 * ## The two windows
 *
 * A recipe's WALKED cost is current — whatever its ingredients cost on the
 * latest invoice — and its confirmation state has no date at all. What the
 * date control governs is everything `item-economics.ts` owns: how many
 * plates went out, what they COLLECTED after discounts (weighted over units,
 * never a mean of line prices), the cost COGS booked for them, and the margin
 * between the two. So the catalogue's Cost is the booked plate cost wherever
 * the recipe sold in the range, and the walked cost "at today's prices" only
 * where it did not — the one place this page needs a cost with no sale behind
 * it. Margin is only ever over a booked cost.
 *
 * That split is the Invoices page's, for the same reason: a worklist that
 * emptied itself at every date change would be a worklist you could not work.
 */

/** Rows the catalogue prints before it stops. */
const CATALOGUE_ROWS = 10
/** Component recipes shown. */
const COMPONENT_ROWS = 6
/** Rows on the phone's list. */
const PHONE_ROWS = 4
/** A recipe costing less than this per serving is treated as costing nothing. */
const ZERO_COST = 0.005
/** "Mod: Remove Cheese", "Mod: No Pickles" — the materializer prices these off the parent plate. */
const REMOVAL_NAME = /^\s*mod:\s*(?:remove|no)\s+/i

export interface RecipeHeadline {
  cells: FigureProps[]
  phoneCells: FigureProps[]
}

export interface RecipeCatalogue {
  rows: Row[]
  meta: string
  note: string
  /**
   * Every category already in use, for the "New recipe" control.
   *
   * The create path offers the account's own vocabulary rather than a free
   * text box: a recipe filed under "Burgers" and another under "burger" are
   * two categories to every grouping in the product, and the catalogue's own
   * Category column is where that shows up first.
   */
  categories: string[]
}

export interface RecipeWork {
  items: QueueItem[]
  meta: string
}

export interface RecipeComponents {
  rows: Row[]
  meta: string
  note: string
}

export interface RecipeRecent {
  rows: MListRow[]
  meta: string
}

/** The page made plain (owner's go, 2026-11-19; mock screen 7). */
export interface RecipesPlain {
  sentence: string
  big: { label: string; value: string; sub: string }
  needs: Array<{ key: string; what: string; why: string; act: string; href: string }>
  /** Sellable recipes, most sold first. */
  rows: Array<{ key: string; name: string; detail: string; cost: string; href: string; tone: "good" | "warn" | "bad" }>
  /** Sellable recipes not shown in `rows`. */
  more: number
  components: number
  categories: string[]
}

/** Toppings and add-ons: the modifier recipes rung on top of a plate. */
export interface RecipeToppings {
  sentence: string
  big: { label: string; value: string; sub: string }
  rows: Array<{
    key: string
    name: string
    detail: string
    each: string
    total: string
    href: string
    tone: "good" | "warn" | "bad"
  }>
  /** Rung over the range with no price behind them. */
  unpriced: number
}

export interface RecipesSections {
  /** The page made plain: how much of food cost rests on unchecked or $0 recipes. */
  plain: SectionData<RecipesPlain>
  headline: SectionData<RecipeHeadline>
  catalogue: SectionData<RecipeCatalogue>
  work: SectionData<RecipeWork>
  components: SectionData<RecipeComponents>
  recent: SectionData<RecipeRecent>
  toppings: SectionData<RecipeToppings>
}

export interface RecipesInput {
  storeId: string | null
  accountId: string
  range: DateRange
  today: Date
}

/* -- loading ---------------------------------------------------------- */

export interface RecipeRow {
  id: string
  name: string
  category: string
  sellable: boolean
  confirmed: boolean
  /** Lines on the recipe itself, component lines included. */
  lines: number
  /** How many OTHER recipes use this one as a component. */
  usedIn: number
  /** Cost per serving AT TODAY'S PRICES, from the batched walk. Null when it could not cost. */
  cost: number | null
  /** Booked plate cost over the range (`item-economics.ts`). Null with no costed sale. */
  plate: number | null
  /** Booked cost of the range's costed plates, in dollars. */
  bookedCost: number
  /** Margin over what was collected, on the booked cost. Null with no costed sale. */
  margin: number | null
  /** At least one line could not be priced. */
  partial: boolean
  /** No line produced any cost — see `RecipeCostResult.emptyWalk`. */
  emptyWalk: boolean
  /** Collected revenue over units sold in the range. Null when nothing sold. */
  price: number | null
  soldQty: number
  /** Collected — after discounts. */
  revenue: number
  /** Days in the range on which the cost walk flagged this recipe as an understatement. */
  partialDays: number
  /** A POS modifier recipe (category "Modifier"): a topping or add-on rung on top of a plate. */
  topping: boolean
  /** "Mod: Remove X" / "Mod: No X": priced off the parent plate, never on its own. */
  removal: boolean
  /** Times the POS rang a modifier mapped to this recipe over the range, per plate. */
  uses: number
}

export interface RecipeData {
  rows: RecipeRow[]
  addedRecently: number
  /** Modifier uses over the range with no recipe mapped — costed at nothing by COGS. */
  unmappedModifierUses?: number
  rangeLabel: string
  today: Date
}

async function loadRecipes(input: RecipesInput): Promise<RecipeData> {
  const { accountId, storeId, range, today } = input
  const { startDate, endDate } = toQueryBounds(range)

  const stores = await getScopedStores(accountId, storeId ?? null)
  const storeIds = stores.map((s) => s.id)

  const d30 = new Date(today)
  d30.setDate(d30.getDate() - 30)

  const [recipes, costs, addedRecently, economics, partialDays, modifierUses] = await Promise.all([
    prisma.recipe.findMany({
      where: { accountId },
      select: {
        id: true,
        itemName: true,
        category: true,
        isSellable: true,
        isConfirmed: true,
        _count: { select: { ingredients: true } },
      },
      orderBy: { itemName: "asc" },
    }),
    // ONE walk for the whole account. Sixty separate `computeRecipeCost` calls
    // take 6.1 seconds because each opens its own memo and re-prices every
    // shared component; this takes 0.8 and returns the same numbers.
    batchRecipeCosts(accountId),
    prisma.recipe.count({ where: { accountId, createdAt: { gte: d30 } } }),
    // Sold, collected, booked cost and margin — the shared definition.
    getItemEconomics({ accountId, storeIds, startDate, endDate }),
    // Bound to the page's range (2026-11-20 audit): it read every row ever
    // written, which grows without limit and printed an all-time count beside
    // figures that are all "over the range". Distinct DATES, not rows — the
    // sentence says "separate days", and one recipe can have several rows a
    // day (one per store, one per POS name mapped to it).
    storeIds.length === 0
      ? Promise.resolve([] as Array<{ recipe_id: string; days: number }>)
      : prisma.$queryRaw<Array<{ recipe_id: string; days: number }>>`
          SELECT "recipeId" AS recipe_id, COUNT(DISTINCT "date")::int AS days
          FROM "DailyCogsItem"
          WHERE "recipeId" IS NOT NULL AND "partialCost"
            AND "storeId" = ANY(${storeIds})
            AND "date" >= ${startDate} AND "date" <= ${endDate}
          GROUP BY 1`,
    // How often each modifier recipe was rung over the range — what the
    // Toppings tab multiplies its cost by. Joined on (store, SKU), the same key
    // the COGS materializer prices modifiers by, and counted per plate
    // (sub-item qty x item qty) the way it does. Measured on prod 2026-12-06:
    // 470 ms for 30 days of three stores, running beside the 0.8 s cost walk.
    storeIds.length === 0
      ? Promise.resolve([] as Array<{ recipe_id: string | null; uses: number }>)
      : prisma.$queryRaw<Array<{ recipe_id: string | null; uses: number }>>`
          SELECT m."recipeId" AS recipe_id, SUM(s."quantity" * i."quantity")::float AS uses
          FROM "OtterOrderSubItem" s
          JOIN "OtterOrderItem" i ON i."id" = s."orderItemId"
          JOIN "OtterOrder" o ON o."id" = i."orderId"
          LEFT JOIN "OtterSubItemMapping" m ON m."storeId" = o."storeId" AND m."skuId" = s."skuId"
          WHERE o."storeId" = ANY(${storeIds})
            AND o."referenceTimeLocal" >= ${startDate} AND o."referenceTimeLocal" <= ${endDate}
          GROUP BY 1`,
  ])

  // A null recipe is the uses rung on a modifier no recipe is mapped to: the
  // materializer books nothing for them, so the Toppings total is a floor.
  const usesById = new Map(
    modifierUses.flatMap((u) => (u.recipe_id ? [[u.recipe_id, Number(u.uses)] as const] : [])),
  )
  const unmappedModifierUses = modifierUses
    .filter((u) => !u.recipe_id)
    .reduce((t, u) => t + Number(u.uses), 0)

  const soldById = rollUpByRecipe(economics.items.values())
  const partialById = new Map(partialDays.map((p) => [p.recipe_id, p.days]))

  // How many OTHER recipes use each one as a component, counted from the
  // walked lines rather than a second query — the walk already holds them.
  const usedIn = new Map<string, number>()
  for (const result of costs.values()) {
    for (const line of result.lines) {
      if (line.kind !== "component") continue
      usedIn.set(line.refId, (usedIn.get(line.refId) ?? 0) + 1)
    }
  }

  return {
    rows: recipes.map((r) => {
      const cost = costs.get(r.id)
      const s = soldById.get(r.id)
      return {
        id: r.id,
        name: r.itemName,
        category: r.category,
        sellable: r.isSellable,
        confirmed: r.isConfirmed,
        lines: r._count.ingredients,
        usedIn: usedIn.get(r.id) ?? 0,
        cost: cost ? cost.totalCost : null,
        partial: cost?.partial ?? false,
        emptyWalk: cost?.emptyWalk ?? false,
        plate: s?.plateCost ?? null,
        bookedCost: s?.costed?.cost ?? 0,
        margin: s?.marginPct ?? null,
        price: s && s.units > 0 ? s.collectedUnitPrice : null,
        soldQty: s?.units ?? 0,
        revenue: s?.collected ?? 0,
        partialDays: partialById.get(r.id) ?? 0,
        topping: r.category.trim().toLowerCase() === "modifier",
        removal: REMOVAL_NAME.test(r.itemName),
        uses: usesById.get(r.id) ?? 0,
      }
    }),
    addedRecently,
    unmappedModifierUses,
    // "custom" forces the concrete dates rather than a preset name, which is
    // what the other six adapters do and what a sentence can carry: "sold over
    // Aug 20 – Aug 27" reads; "sold over Yesterday" does not.
    rangeLabel: rangeLabel(range, "custom"),
    today,
  }
}

/* -- helpers ---------------------------------------------------------- */

/**
 * A recipe that reports a cost nobody computed.
 *
 * `emptyWalk` means no line produced any cost. Combined with `sellable` it is
 * a PLATE that declares a food cost of zero — the walk fell through to
 * `foodCostOverride`, and an override of $0.00 is stored identically to an
 * override somebody meant. See `RecipeCostResult.emptyWalk`.
 */
const costsNothing = (r: RecipeRow) =>
  r.emptyWalk && (r.cost === null || Math.abs(r.cost) < ZERO_COST)

/** `item-economics.ts`'s margin: booked cost over collected. Never today's walk. */
const marginOf = (r: RecipeRow): number | null => r.margin

/**
 * The Cost cell: the booked plate cost where the recipe sold in range, else
 * the walk at today's prices — labelled, because it is a different figure.
 */
const costCell = (r: RecipeRow): string =>
  r.plate !== null ? unitCost(r.plate) : r.cost === null ? "—" : `${unitCost(r.cost)} today`

/* -- sections --------------------------------------------------------- */

/**
 * The strip, and the cell the prototype gives to AI.
 *
 * `P.recipes` reads `Recipes 128 · +6 this month` / `Confirmed 114 · 89.1%` /
 * `AI-generated, unconfirmed 9 · waiting on you` / `Uncosted 5 · missing an
 * ingredient price`. Two of those four have no data at all here:
 *
 *   - **`Recipe.isAiGenerated` is false on all 60 rows.** There is not one
 *     AI-generated recipe in the account, so the third cell would count a
 *     population of size zero. What is genuinely unconfirmed is 34 recipes a
 *     person typed, and the cell that matters about them is not how many they
 *     are but what rides on them — §2 of the measurement: 21 are sellable and
 *     carry 21.4% of ninety days' revenue.
 *
 *   - **Nothing is uncosted.** All 129 lines price; zero partial, zero
 *     unmatched, zero matched-without-a-price. The fourth cell would read
 *     zero. What IS wrong sits one layer up and gets the cell instead: plates
 *     whose cost was never computed at all.
 */
function headlineOf(d: RecipeData): RecipeHeadline {
  const total = d.rows.length
  const confirmed = d.rows.filter((r) => r.confirmed).length
  const sellable = d.rows.filter((r) => r.sellable)
  const unconfirmedRevenue = sellable
    .filter((r) => !r.confirmed)
    .reduce((t, r) => t + r.revenue, 0)
  const totalRevenue = sellable.reduce((t, r) => t + r.revenue, 0)
  const share = totalRevenue > 0 ? (unconfirmedRevenue / totalRevenue) * 100 : null
  const zeroCost = sellable.filter(costsNothing)

  const unconfirmedCell: FigureProps = {
    label: "On unconfirmed recipes",
    value: money(unconfirmedRevenue),
    delta: share === null ? d.rangeLabel : `${pct(share, { scaled: true })} of ${d.rangeLabel}`,
    deltaTone: unconfirmedRevenue > 0 ? "is-down" : "is-flat",
  }
  const zeroCell: FigureProps = {
    label: "Plates costing nothing",
    value: count(zeroCost.length),
    delta:
      zeroCost.length === 0
        ? "every plate is costed"
        : /*
           * NOT "at 100% margin". The catalogue below deliberately prints an
           * em dash in the margin column for exactly these plates, and its own
           * note says why: the $0.00 is a recipe-level override standing in for
           * a cost nobody computed, so a margin against it is arithmetic on a
           * placeholder. This cell was stating as fact the one number the table
           * four inches under it refuses to state.
           */
          `${money(zeroCost.reduce((t, r) => t + r.revenue, 0))} sold with no cost behind it`,
    deltaTone: zeroCost.length > 0 ? "is-down" : "is-flat",
  }

  return {
    cells: [
      {
        label: "Recipes",
        value: count(total),
        // The prototype's own delta is "+6 this month". Nothing has been added
        // in thirty days — the same sentence the Ingredients page prints, for
        // the same reason and about the same fortnight in early May.
        delta:
          d.addedRecently === 0 ? "none added in 30 days" : `${d.addedRecently} added in 30 days`,
        // Flat either way, and for the reason the Ingredients strip carries in
        // full: nothing adds recipes on its own, so a book that did not grow
        // is the state this product is built to be in, not a fault. The two
        // cells that follow — unconfirmed revenue and plates costing nothing —
        // are the ones on this strip that earned the accent.
        deltaTone: "is-flat",
      },
      {
        label: "Confirmed",
        value: count(confirmed),
        delta: total > 0 ? pct((confirmed / total) * 100, { scaled: true }) : "—",
        deltaTone: confirmed < total ? "is-down" : "is-flat",
      },
      unconfirmedCell,
      zeroCell,
    ],
    phoneCells: [zeroCell, unconfirmedCell],
  }
}

/**
 * The catalogue, WITHOUT the prototype's `Yield` column.
 *
 * `Recipe.servingSize` is 1 on all 60 rows and there was no way to type
 * another, so a yield column would have been sixty ones — a glance for
 * nothing, with the per-serving cost beside it already per one. The recipe
 * editor can set a yield now, so this stops being permanently true the first
 * time somebody enters a batch; the column comes back when the data does, and
 * the recipe's own page shows "Batch $48.20 ÷ 24 fl oz" in the meantime. The
 * prototype's component section assumed the same shape (`House sauce · 96 oz
 * · $0.22 / oz`); see `componentsOf`.
 *
 * Sellable recipes only. Nineteen of the sixty are modifiers that never sell
 * on their own, and a `Margin` column against a null price is a column of
 * noise; they get the component table instead, where they belong.
 */
function catalogueOf(d: RecipeData): RecipeCatalogue {
  const sellable = d.rows.filter((r) => r.sellable)
  // Worst first: a plate with no cost, then by what it sold. A catalogue
  // sorted alphabetically buries the two rows the page exists to show.
  const ordered = [...sellable].sort((a, b) => {
    const aBad = costsNothing(a) ? 1 : 0
    const bBad = costsNothing(b) ? 1 : 0
    if (aBad !== bBad) return bBad - aBad
    return b.revenue - a.revenue
  })
  const shown = ordered.slice(0, CATALOGUE_ROWS)
  const priced = sellable.filter((r) => r.price !== null).length

  return {
    rows: shown.map((r) => {
      const margin = marginOf(r)
      const zero = costsNothing(r)
      return {
        key: r.id,
        href: `/dashboard/recipes/${r.id}`,
        cells: {
          recipe: r.name,
          category: r.category,
          cost: zero ? { v: "$0.00", cls: "hot" } : costCell(r),
          // An em-dash, never a zero. A recipe with no observed sale in the
          // range has no price — printing $0.00 would read as "given away".
          price: r.price === null ? "—" : unitCost(r.price),
          /*
           * A COST NOBODY COMPUTED YIELDS NO MARGIN.
           *
           * `costsNothing` means the recipe has no ingredient lines at all, so
           * the $0.00 in the cost cell beside this one is a recipe-level
           * OVERRIDE standing in for a figure that was never worked out. A
           * margin taken against it is arithmetic on a placeholder: "The
           * Reverse Bun" sold three plates for $24 and this column called that
           * 100.0%, at the top of the table, in the same type as the eighty-two
           * per cent beside it that is measured.
           *
           * The recipe's own page already refuses to do this and says why —
           * "not a plate cost that happens to be low" — and the note under
           * this very table states the principle for the price column: "a
           * plate nobody bought has no margin rather than a margin of
           * nothing". Same rule, the other column.
           *
           * Nothing is hidden by the em dash: the cost cell still shows $0.00
           * in the accent, the State column still reads "No lines", and the
           * strip above still counts the plate. What goes is only the figure
           * that cannot be derived.
           */
          margin:
            margin === null || zero
              ? "—"
              : pct(margin, { scaled: true }),
          /*
           * TWO STATES, NOT ONE. A plate costing nothing because it has no
           * lines and a plate costing nothing because not one of its lines
           * could be priced are different problems with different fixes, and
           * this column called both "No lines" — a false sentence about a
           * recipe whose lines are the whole trouble. `lines` is the row's
           * own ingredient count, so the two are trivially separable and the
           * recipe's own page has said so since the walk started carrying
           * `hasLines`.
           */
          state: zero
            ? { v: r.lines === 0 ? "No lines" : "Nothing priced", cls: "hot" }
            : r.confirmed
              ? "Confirmed"
              : { v: "Unconfirmed", cls: "hot" },
        },
      }
    }),
    categories: [...new Set(d.rows.map((r) => r.category).filter(Boolean))].sort(),
    meta: `${count(sellable.length)} sellable · ${count(shown.length)} shown`,
    note:
      `Sorted by what is wrong with it, then by what it sold. ` +
      `Cost is what COGS booked per plate over ${d.rangeLabel}, and price is what a plate ` +
      `collected after discounts; a plate that did not sell shows its recipe at today's prices, ` +
      `marked "today", and no margin. ` +
      `${count(priced)} of ${count(sellable.length)} carry an observed price over ${d.rangeLabel}; ` +
      `the rest show an em-dash rather than a zero, because a plate nobody bought has no margin ` +
      `rather than a margin of nothing. A plate with no lines shows one too: its $0.00 is an ` +
      `override standing in for a cost nobody computed, and a margin against that is arithmetic ` +
      `on a placeholder. No yield column: every recipe in this account yields 1.`,
  }
}

/**
 * The queue, which leads with one plate rather than a tally.
 *
 * The prototype leads with *"Nine AI-generated recipes are unconfirmed"* and
 * follows with *"Five recipes cannot be costed"*. Nothing is AI-generated here
 * and nothing is uncosted in that sense, so both items are about empty sets.
 *
 * What replaces them is the finding the measurement turned up: **a sellable
 * slider that declares a food cost of $0.00, is marked confirmed, and has been
 * flagged `partialCost` on every day it has ever appeared in COGS.** One plate,
 * named, beats a count — and it is worth more than the unconfirmed tally
 * underneath it because nobody is looking for it.
 */
function workOf(d: RecipeData): RecipeWork {
  const items: QueueItem[] = []
  const sellable = d.rows.filter((r) => r.sellable)
  const zeroCost = sellable.filter(costsNothing).sort((a, b) => b.revenue - a.revenue)

  if (zeroCost.length > 0) {
    const worst = zeroCost[0]
    items.push({
      key: "zero-cost",
      tone: "bad",
      lead: count(zeroCost.length),
      unit: zeroCost.length === 1 ? "plate" : "plates",
      title: "Sold, and costing nothing",
      body:
        (worst.lines === 0
          ? `"${worst.name}" has no ingredient lines at all, so nothing was ever costed and its `
          : `"${worst.name}" has ${count(worst.lines)} ingredient ` +
            `${worst.lines === 1 ? "line" : "lines"} and not one of them could be priced, so its `) +
        `recipe-level override stands in as the answer: ${unitCost(worst.cost ?? 0)} a serving. ` +
        (worst.soldQty > 0
          ? `It sold ${count(worst.soldQty)} for ${money(worst.revenue)} over ${d.rangeLabel}, ` +
            `against a cost nobody computed — which is why the margin column shows an em dash ` +
            `rather than the 100% that arithmetic would give. `
          : "") +
        (worst.partialDays > 0
          ? `The cost walk has flagged it as an understatement on ${count(worst.partialDays)} ` +
            `separate days over ${d.rangeLabel} and no rule has ever surfaced it.`
          : "") +
        (zeroCost.length > 1
          ? ` ${count(zeroCost.length - 1)} more ${zeroCost.length === 2 ? "plate reports" : "plates report"} a cost nobody computed.`
          : ""),
      act: "Give it lines",
      href: `/dashboard/recipes/${worst.id}`,
    })
  }

  const unconfirmed = sellable.filter((r) => !r.confirmed)
  const unconfirmedRevenue = unconfirmed.reduce((t, r) => t + r.revenue, 0)
  // What those recipes put INTO cost of goods, which is the half the revenue
  // figure does not say — the cost COGS actually booked for them in range.
  const unconfirmedCogs = unconfirmed.reduce((t, r) => t + r.bookedCost, 0)
  if (unconfirmed.length > 0) {
    const biggest = [...unconfirmed].sort((a, b) => b.revenue - a.revenue).slice(0, 3)
    items.push({
      key: "unconfirmed",
      tone: "warn",
      lead: count(unconfirmed.length),
      unit: "recipes",
      title: "Costing real plates, unconfirmed",
      body:
        `${money(unconfirmedRevenue)} sold over ${d.rangeLabel} on recipes nobody has checked — ` +
        `${biggest.map((r) => r.name).join(", ")} lead them, and ${money(unconfirmedCogs)} of ` +
        `cost of goods over the same window comes off their lines. ` +
        `These feed the COGS page, the menu margins and the P&L food line, so confirming is not ` +
        `bookkeeping: it is whether those three are reading a quantity somebody stands behind. ` +
        // CONFIRMING CHANGES NO NUMBER, and the product has never said so.
        // `isConfirmed` is written by `confirmRecipe`, read by this page and
        // the recipe's own header, and by nothing in the cost chain — the
        // COGS materializer costs an unconfirmed recipe exactly as it costs a
        // confirmed one. That is the right behaviour (gating COGS on a
        // checkbox would take real cost OUT of the P&L and make food cost
        // look better the less anybody had checked), but a control that
        // silently changes nothing is worse than one that says what it is.
        `Confirming does not change any of those figures: the cost is counted either way, and ` +
        `the mark records that a person has read the lines. ` +
        `None of them is AI-generated — every recipe in this account was typed by hand.`,
      act: "Open the catalogue",
      href: "/dashboard/recipes",
    })
  }

  return { items, meta: `${plural(items.length, "thing")} to do` }
}

/**
 * Component recipes — the one section of the prototype that lands as drawn,
 * with two corrections.
 *
 * There are 15 rather than 3, and the prototype's per-unit shape (`House sauce
 * · 96 oz · $0.22 / oz`) has no data: `servingSize` is 1 everywhere, so there
 * is no batch yield to divide a cost by. The column is the component's own
 * cost per serving instead.
 *
 * The second correction is the one worth a marker. `Double Slider` is a
 * component of four recipes AND the top-selling plate in the account at
 * 242,865 sold. Listing it next to `Straight Cut Fries` without saying so
 * invites the reader to file it as a prep item, and a reader who "tidies up"
 * a prep item that is actually the best-selling burger has been misled by the
 * table.
 */
function componentsOf(d: RecipeData): RecipeComponents {
  const used = d.rows.filter((r) => r.usedIn > 0).sort((a, b) => b.usedIn - a.usedIn)
  const shown = used.slice(0, COMPONENT_ROWS)
  const alsoSold = used.filter((r) => r.sellable && r.soldQty > 0)

  return {
    rows: shown.map((r) => ({
      key: r.id,
      href: `/dashboard/recipes/${r.id}`,
      cells: {
        component: r.name,
        cost: r.cost === null ? "—" : unitCost(r.cost),
        usedIn: count(r.usedIn),
        // The marker. A component that is also on the menu is not a prep item.
        also:
          r.sellable && r.soldQty > 0
            ? { v: `sold ${count(r.soldQty)}`, cls: "hot" }
            : "prep only",
      },
    })),
    meta: `${count(used.length)} used inside others · ${count(shown.length)} shown`,
    note: (() => {
      const yieldNote =
        `No yield column: every recipe in this account yields 1, so there is no batch to ` +
        `divide a cost across.`
      if (alsoSold.length === 0) return `Every component here is prep only. ${yieldNote}`
      // Three names, then a count. The full list runs to nine here and takes
      // five lines under a six-row table — a note longer than the thing it
      // annotates is not a note.
      const named = alsoSold.slice(0, 3).map((r) => r.name).join(", ")
      const rest = alsoSold.length - 3
      return (
        `${alsoSold.length === 1 ? "One of these is" : `${count(alsoSold.length)} of these are`} ` +
        `also sold on ${alsoSold.length === 1 ? "its" : "their"} own — ${named}` +
        (rest > 0 ? ` and ${count(rest)} more` : "") +
        ` — so ${alsoSold.length === 1 ? "it is" : "they are"} both a line inside other recipes ` +
        `and a plate over ${d.rangeLabel}. ${yieldNote}`
      )
    })(),
  }
}

/** Rows the plain list shows. */
const PLAIN_ROWS = 8

/** Exported for its test only; the page reads it through the `plain` section. */
export function plainOf(d: RecipeData): RecipesPlain {
  const total = d.rows.length
  const confirmed = d.rows.filter((r) => r.confirmed).length
  const sellable = d.rows.filter((r) => r.sellable)
  const unconfirmed = sellable.filter((r) => !r.confirmed).sort((a, b) => b.revenue - a.revenue)
  const unconfirmedRevenue = unconfirmed.reduce((t, r) => t + r.revenue, 0)
  const zero = sellable.filter(costsNothing).sort((a, b) => b.revenue - a.revenue)
  const isAre = (n: number) => (n === 1 ? "is" : "are")

  const parts = [`${plural(total, "recipe")}.`]
  parts.push(confirmed === total ? `All ${isAre(2)} confirmed.` : `${count(confirmed)} ${isAre(confirmed)} confirmed.`)
  const unconfirmedSold = unconfirmed.filter((r) => r.soldQty > 0).length
  if (unconfirmedSold > 0) {
    parts.push(
      `${count(unconfirmedSold)} that sold ${unconfirmedSold === 1 ? "isn't" : "aren't"} confirmed yet but ${isAre(unconfirmedSold)} costing real plates` +
        (unconfirmedRevenue > 0 ? `, ${money(unconfirmedRevenue)} of sales over ${d.rangeLabel}.` : "."),
    )
  } else if (unconfirmed.length > 0) {
    parts.push(`${count(unconfirmed.length)} on the menu ${unconfirmed.length === 1 ? "isn't" : "aren't"} confirmed yet and did not sell over ${d.rangeLabel}.`)
  }
  if (zero.length > 0) {
    parts.push(
      `${plural(zero.length, "recipe")} cost${zero.length === 1 ? "s" : ""} $0 because no line on ${zero.length === 1 ? "it" : "them"} has a price.`,
    )
  }

  const needs: RecipesPlain["needs"] = []
  if (zero.length > 0) {
    needs.push({
      key: "zero",
      what: `${plural(zero.length, "recipe")} cost${zero.length === 1 ? "s" : ""} $0, no line has a price`,
      why: `"${zero[0].name}" leads them. Its food cost is not counted until a line is priced.`,
      act: "Fix",
      href: `/dashboard/recipes/${zero[0].id}`,
    })
  }
  if (unconfirmed.length > 0) {
    needs.push({
      key: "confirm",
      what: `${plural(unconfirmed.length, "recipe")} to confirm`,
      why: `"${unconfirmed[0].name}" sells the most of them. Confirming changes no figure; it records that someone read the lines.`,
      act: "Confirm",
      href: `/dashboard/recipes/${unconfirmed[0].id}`,
    })
  }

  const ordered = [...sellable].sort((a, b) => b.revenue - a.revenue || a.name.localeCompare(b.name))
  const shown = ordered.slice(0, PLAIN_ROWS)

  return {
    sentence: parts.join(" "),
    big: {
      label: "Confirmed",
      value: `${count(confirmed)} of ${count(total)}`,
      sub:
        total - confirmed === 0
          ? "every recipe is confirmed"
          : `${count(total - confirmed)} unconfirmed` + (unconfirmedRevenue > 0 ? ` · on ${money(unconfirmedRevenue)} of sales` : ""),
    },
    needs,
    rows: shown.map((r) => {
      const z = costsNothing(r)
      return {
        key: r.id,
        name: r.name,
        detail: `${r.category} · ${r.confirmed ? "confirmed" : "not confirmed"}`,
        cost: z ? "$0, no price" : costCell(r),
        href: `/dashboard/recipes/${r.id}`,
        tone: z ? "bad" : r.confirmed ? "good" : "warn",
      }
    }),
    more: ordered.length - shown.length,
    components: d.rows.filter((r) => r.usedIn > 0).length,
    categories: [...new Set(d.rows.map((r) => r.category).filter(Boolean))].sort(),
  }
}

/** The phone's list: what is wrong first, then what sells. */
function recentOf(d: RecipeData): RecipeRecent {
  const sellable = d.rows.filter((r) => r.sellable)
  const ordered = [...sellable].sort((a, b) => {
    const aBad = costsNothing(a) ? 1 : 0
    const bBad = costsNothing(b) ? 1 : 0
    if (aBad !== bBad) return bBad - aBad
    return b.revenue - a.revenue
  })

  return {
    rows: ordered.slice(0, PHONE_ROWS).map((r) => {
      const margin = marginOf(r)
      const zero = costsNothing(r)
      return {
        key: r.id,
        href: `/dashboard/recipes/${r.id}`,
        title: r.name,
        detail: zero
          ? "no lines · costed at nothing"
          : `${r.category} · ${r.confirmed ? "confirmed" : "unconfirmed"}`,
        value: zero ? "$0.00" : costCell(r),
        note: margin === null ? "no sale in range" : `${pct(margin, { scaled: true })} margin`,
        noteTone: zero ? "down" : "up",
      }
    }),
    meta: `${count(sellable.length)} sellable`,
  }
}

/**
 * Toppings and add-ons. Produce like lettuce, tomato and onion is not in the
 * burger recipes on this account: it comes in through the modifiers the
 * register rings on top ("Add Lettuce", "Chris Way"), and the COGS
 * materializer adds each one's recipe cost to the plate it was rung on. That
 * cost was in every plate cost and named on no page (owner, 2026-12-06), so
 * this lists each modifier recipe, what one costs at today's prices, how often
 * it was rung, and what that came to.
 *
 * Removals ("Mod: Remove Cheese") are priced off the plate they come off, so
 * they carry no cost of their own here. A modifier whose walk could not price
 * a line says so instead of showing a figure.
 */
export function toppingsOf(d: RecipeData): RecipeToppings {
  const toppings = d.rows.filter((r) => r.topping)
  // A modifier with no ingredient lines prices from its hand-set figure ("Extra
  // Crispy" adds nothing; "Loaded Plain" is a credit). That is a real number,
  // but it is not an ingredient price, so it is labelled as what it is.
  const handSet = (r: RecipeRow) => r.emptyWalk && r.lines === 0
  const priced = (r: RecipeRow) => !r.removal && r.cost !== null && !r.partial
  const spendOf = (r: RecipeRow) => (priced(r) ? r.uses * (r.cost as number) : 0)
  const spend = toppings.reduce((t, r) => t + spendOf(r), 0)
  const booked = d.rows.reduce((t, r) => t + r.bookedCost, 0)
  const rung = toppings.filter((r) => r.uses > 0)
  const unpriced = rung.filter((r) => !r.removal && !priced(r))
  const unmapped = Math.round(d.unmappedModifierUses ?? 0)

  const ordered = [...toppings].sort((a, b) => {
    const diff = spendOf(b) - spendOf(a)
    return diff !== 0 ? diff : b.uses - a.uses || a.name.localeCompare(b.name)
  })

  const share = booked > 0 ? spend / booked : null
  return {
    sentence:
      rung.length === 0
        ? `No topping or add-on was rung over ${d.rangeLabel}.`
        : `Toppings and add-ons rung on plates came to ${money(spend)} over ${d.rangeLabel} at ` +
          `today's prices` +
          (share !== null ? `, ${pct(share)} of the food cost booked` : "") +
          `. Anything rung as a topping, like lettuce, tomato and onion, is costed here and added ` +
          `to the plate it was rung on; a bundle like Chris's Way counts once each time it is rung, ` +
          `apart from the single toppings.` +
          (unmapped > 0
            ? ` ${count(unmapped)} more ${unmapped === 1 ? "was" : "were"} rung on add-ons with no ` +
              `recipe yet, costed at nothing, so this is the least it came to.`
            : ""),
    big: {
      label: "Toppings and add-ons",
      value: money(spend),
      sub: `${count(rung.length)} rung over ${d.rangeLabel}`,
    },
    rows: ordered.map((r) => {
      const missing = !r.removal && !priced(r)
      const each = r.removal
        ? "Taken off the plate"
        : missing
          ? "Missing a price"
          : handSet(r)
            ? Math.abs(r.cost as number) < ZERO_COST
              ? "Adds nothing"
              : (r.cost as number) < 0
                ? `${unitCost(-(r.cost as number))} credit, set by hand`
                : `${unitCost(r.cost)} set by hand`
            : unitCost(r.cost)
      return {
        key: r.id,
        name: r.name.replace(/^\s*mod:\s*/i, ""),
        detail: r.uses > 0 ? `${count(Math.round(r.uses))} rung` : "not rung in range",
        each,
        total: r.removal || missing ? "—" : money(spendOf(r)),
        href: `/dashboard/recipes/${r.id}`,
        tone: missing && r.uses > 0 ? "bad" : "good",
      }
    }),
    unpriced: unpriced.length,
  }
}

/* -- assembly --------------------------------------------------------- */

export function getRecipesSectionPromises(
  input: RecipesInput,
): StreamedSections<RecipesSections> {
  const dataP = classify(() => loadRecipes(input), {
    retryAction: "retryRecipes",
    isEmpty: (d) => d.rows.length === 0,
    /*
     * `no_recipes`, not `no_match`: `d.rows` comes from
     * `recipe.findMany({ where: { accountId } })`, which is unfiltered by
     * range and by store. The recipe book is empty account-wide or it is not,
     * and widening anything cannot make it otherwise.
     */
    emptyReason: "no_recipes",
  })

  const s = <T,>(f: (d: RecipeData) => T) =>
    guardSection(dataP.then((sd) => mapReady(sd, f)), "retryRecipes")

  return {
    plain: s(plainOf),
    headline: s(headlineOf),
    catalogue: s(catalogueOf),
    work: s(workOf),
    components: s(componentsOf),
    recent: s(recentOf),
    toppings: s(toppingsOf),
  }
}

export async function getRecipesSections(input: RecipesInput): Promise<RecipesSections> {
  return awaitSections(getRecipesSectionPromises(input))
}
