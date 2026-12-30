import { randomUUID } from "crypto"
import { prisma } from "@/lib/prisma"
import { bustTags, monthTagsForRange } from "@/lib/cache/cached"
import { startOfDayUTC } from "@/lib/date-utils"
import { loadRunCosts, type RunCosts } from "@/lib/cogs-run-costs"
import {
  computeRecipeCost,
  type RecipeCostLine,
  type RecipeCostResult,
  RecipeCycleError,
  RecipeNotFoundError,
} from "@/lib/recipe-cost"
import {
  CONTAINER_GROUP_CANONICALS,
  CONTAINER_GROUP_LABELS,
  PACKAGING_SCENARIO,
  addContainerCounts,
  emptyContainerCounts,
  isTakeawayFulfillmentMode,
  packOrderCostAware,
  type ContainerGroup,
} from "@/lib/container-packaging"
import { CogsStatus, Prisma } from "@/generated/prisma/client"
import { packToppingMultiplier } from "@/lib/pack-toppings"
import { removalWord, removalWordPattern } from "@/lib/removal-words"

/** One day's modifier usage, aggregated by parent item name. */
export type ModifierUsage = {
  /** Extra dollars of COGS on this day attributable to modifiers on this item. */
  extraLineCost: number
  /** Did every modifier SKU have a mapped + costed recipe? If not, mark MISSING_COST. */
  missingMappings: boolean
  /** Running partial list of `(modifierName, uses)` for debugging / UI. */
  breakdown: Array<{ skuId: string; name: string; uses: number; unitCost: number | null }>
  /**
   * "Remove …" / "No …" modifiers on this item. Their credit depends on the
   * PARENT's recipe (one slice off a single, two off a double), which this
   * bucketing pass does not know, so they are carried to `computeFoodCogsRows`
   * and priced there. Optional so a hand-built usage without any still reads.
   */
  removals?: Array<{ match: RemovalMatch; uses: number }>
  /**
   * Uses of a halal add-on ("Mod: Make Halal") on this item, after the pack
   * rule. Like a removal, its dollars depend on the PARENT's recipe (a
   * Double's beef, not a single's), so they are priced in `computeFoodCogsRows`.
   */
  halalUses?: number
}

/** Which of a parent's ingredient lines a removal modifier takes off. */
export type RemovalMatch = {
  /** Canonical ingredient ids the removal recipe lists, when it lists any. */
  ingredientIds: string[]
  /** Otherwise the word after "Remove"/"No" ("cheese"), matched in line names. */
  token: string | null
}

/**
 * A modifier recipe named "Mod: Remove Cheese" or "Mod: No Pickles" takes an
 * ingredient OFF the plate. It used to cost a flat $0 — the recipe had no
 * lines and a $0 fallback — so a slider sold without cheese was still charged
 * for its cheese. A flat negative would be wrong the other way: "Remove
 * Cheese" is rung on singles (1 slice), doubles (2) and triples (3). So the
 * name marks it a removal, and what it removes is priced from the parent.
 *
 * Which ingredient: the removal recipe's own ingredient lines when it has any
 * (exact, by canonical id), else the word after Remove/No matched against the
 * parent's line names ("cheese" matches "american cheese yellow 160").
 */
export function removalMatchFor(result: RecipeCostResult): RemovalMatch | null {
  const token = removalWord(result.itemName)
  if (token === null) return null
  const ingredientIds = result.lines.filter((l) => l.kind === "ingredient").map((l) => l.refId)
  return { ingredientIds, token: ingredientIds.length > 0 ? null : token }
}

/**
 * A recipe named "Mod: Make Halal" (no lines) marks a slider as halal. Owner,
 * 2026-12-09: a halal slider uses halal ground beef one for one in place of
 * regular, so food cost charges the price difference on the beef.
 */
export function halalSwapFor(result: RecipeCostResult): boolean {
  return /halal/i.test(result.itemName)
}

/**
 * The beefs a halal add-on swaps between, priced per the SAME unit. Costs are
 * dollars per recipe unit with the yield loss folded in, so their ratio is the
 * ratio of what a plate's beef costs either way. An account can hold several
 * regular "ground beef" canonicals (a "return/cancelled order" twin has no
 * unit and no cost), so every costed one is carried and the one the parent's
 * recipe actually uses is the one priced.
 */
export type HalalBeefPrices = {
  regulars: Array<{ id: string; unitCost: number }>
  halalUnitCost: number
}

/**
 * Pick the beef canonicals out of an account, the way the inventory side does
 * (`bought-vs-sold.ts`): regular = "ground beef" without "halal", halal =
 * "ground beef … halal". Only canonicals with a recipe unit can carry a cost,
 * so the unit-less twins are left out. Null when either side is missing.
 */
export function pickHalalBeefs<T extends { name: string; recipeUnit: string | null }>(
  canonicals: T[]
): { regulars: T[]; halal: T } | null {
  const usable = canonicals.filter((c) => c.recipeUnit != null)
  const regulars = usable.filter((c) => /ground beef/i.test(c.name) && !/halal/i.test(c.name))
  const halal = usable.find((c) => /ground beef.*halal/i.test(c.name))
  return regulars.length > 0 && halal ? { regulars, halal } : null
}

/**
 * The extra dollars ONE use of a halal add-on costs on ONE of the parent:
 * one slider's worth of the parent's regular beef (the same walk a removal
 * credit does), re-priced at halal beef. That is quantity × (halal − regular)
 * per unit. Either beef or a price missing means `prices` is null and the
 * premium is $0 — an unpriced swap must not crash the day's costing.
 */
async function halalPremiumPerUse(
  parent: RecipeCostResult,
  prices: HalalBeefPrices | null,
  costFor: (recipeId: string) => Promise<RecipeCostResult | null>
): Promise<number> {
  if (!prices || !(prices.halalUnitCost > 0)) return 0
  for (const regular of prices.regulars) {
    if (!(regular.unitCost > 0)) continue
    const regularBeefCost = await removalCreditPerUse(
      parent,
      { ingredientIds: [regular.id], token: null },
      costFor
    )
    if (regularBeefCost > 0) return regularBeefCost * (prices.halalUnitCost / regular.unitCost - 1)
  }
  return 0
}

function lineMatches(line: RecipeCostLine, match: RemovalMatch): boolean {
  if (line.kind !== "ingredient") return false
  if (match.ingredientIds.length > 0) return match.ingredientIds.includes(line.refId)
  return match.token !== null && removalWordPattern(match.token).test(line.name)
}

/**
 * The dollars ONE use of a removal takes off ONE of the parent.
 *
 * The parent's own matching lines when it has them — a Double Slider's two
 * slices, per serving. When it has none, the first sub-recipe that does,
 * counted ONCE: a combo of two sliders rings "Remove Cheese" per slider (the
 * style modifiers measure ~1.6 per combo), so one use is one slider's cheese,
 * not the whole combo's. Depth-limited, since recipes can nest.
 */
export async function removalCreditPerUse(
  parent: RecipeCostResult,
  match: RemovalMatch,
  costFor: (recipeId: string) => Promise<RecipeCostResult | null>,
  depth = 0
): Promise<number> {
  const serving = parent.servingSize > 0 ? parent.servingSize : 1
  const direct = parent.lines
    .filter((l) => lineMatches(l, match))
    .reduce((t, l) => t + (l.lineCost > 0 ? l.lineCost : 0), 0)
  if (direct > 0) return direct / serving
  if (depth >= 3) return 0
  for (const line of parent.lines) {
    if (line.kind !== "component") continue
    const sub = await costFor(line.refId)
    if (!sub) continue
    const credit = await removalCreditPerUse(sub, match, costFor, depth + 1)
    if (credit > 0) return credit
  }
  return 0
}

type ComputedRow = {
  storeId: string
  date: Date
  itemName: string
  category: string
  recipeId: string | null
  qtySold: number
  salesRevenue: number
  unitCost: number | null
  lineCost: number
  status: CogsStatus
  partialCost: boolean
  /** "invoice" | "manual" | "mixed" | "override" | null. See schema. */
  costSource: string | null
}

/**
 * Reduce the per-line costSource markers on a RecipeCostResult down to one
 * provenance label for the materialized row. Returns null when no usable
 * cost was produced (UNMAPPED or fully-missing).
 */
function summarizeCostSource(
  result: RecipeCostResult | null | undefined,
  hasBase: boolean
): string | null {
  if (!result || !hasBase) return null
  let sawInvoice = false
  let sawManual = false
  let sawAnyLineCost = false
  for (const line of result.lines) {
    if (line.lineCost > 0 || line.unitCost != null) sawAnyLineCost = true
    if (line.costSource === "invoice") sawInvoice = true
    if (line.costSource === "manual") sawManual = true
  }
  if (!sawAnyLineCost) {
    // total > 0 with no per-line costs means foodCostOverride was applied.
    return "override"
  }
  if (sawInvoice && sawManual) return "mixed"
  if (sawManual) return "manual"
  return "invoice"
}

type FoodMenuRow = {
  itemName: string
  category: string
  fpQuantitySold: number | null
  tpQuantitySold: number | null
  fpTotalSales: number | null
  tpTotalSales: number | null
}

type ContainerGroupCost = {
  unitCost: number | null
  partialCost: boolean
}

const DAILY_COGS_TRANSACTION_TIMEOUT_MS = 20_000
const DEFAULT_DAY_CONCURRENCY = 3

function containerUnitCostMap(
  costs: Record<ContainerGroup, ContainerGroupCost>
): Record<ContainerGroup, number | null> {
  return Object.fromEntries(
    (Object.keys(CONTAINER_GROUP_LABELS) as ContainerGroup[]).map((group) => [group, costs[group].unitCost])
  ) as Record<ContainerGroup, number | null>
}

/**
 * Compute and idempotently upsert DailyCogsItem rows for one (storeId, date).
 *
 * Three cross-cutting rules:
 *
 *  1. **Diagnostics are materialized** — sold items with no recipe mapping get
 *     UNMAPPED rows, and mapped items with no base cost get MISSING_COST rows.
 *     Both carry sales/qty so COGS coverage can be measured against all sales.
 *
 *  2. **Modifier cost is applied once** — Otter can report the same item under
 *     multiple categories on one day. Modifier COGS is bucketed by parent item,
 *     then allocated across same-item rows by sold quantity so it is not
 *     duplicated for each category row.
 *
 *  3. **No history wipes** — writes are upserts keyed on
 *     (storeId, date, itemName, category). The only delete is bounded to this
 *     exact (storeId, date) and only drops items that are no longer in the
 *     newly-computed set (Otter no longer reports them, or they fell out of
 *     the cutoff). It can never reach across days.
 */
async function recomputeDailyCogsForDay(input: {
  storeId: string
  date: Date
  accountId: string
  costs: RunCosts
}): Promise<{ rowsUpserted: number; rowsDeleted: number; rowsChanged: number }> {
  const { storeId, accountId, costs } = input
  const date = startOfDayUTC(input.date)

  const dayEnd = new Date(date)
  dayEnd.setUTCHours(23, 59, 59, 999)

  const [menuRows, mappings, recipes] = await Promise.all([
    prisma.otterMenuItem.findMany({
      where: {
        storeId,
        isModifier: false,
        date: { gte: date, lte: dayEnd },
      },
      select: {
        date: true,
        itemName: true,
        category: true,
        fpQuantitySold: true,
        tpQuantitySold: true,
        fpTotalSales: true,
        tpTotalSales: true,
      },
    }),
    prisma.otterItemMapping.findMany({
      where: { storeId },
      select: { otterItemName: true, recipeId: true },
    }),
    prisma.recipe.findMany({
      where: { accountId },
      select: { id: true, itemName: true, category: true },
    }),
  ])

  const mappingByName = new Map(mappings.map((m) => [m.otterItemName, m.recipeId]))

  /*
   * The name fallback, and why an ambiguous name now maps to NOTHING —
   * unless the POS row's own category breaks the tie.
   *
   * This was `new Map(recipes.map(r => [r.itemName.toLowerCase(), r.id]))` over
   * a `findMany` with no `orderBy`. Recipes are unique on
   * (accountId, itemName, category), so two can share a name across categories
   * — a "Fries" side and a "Fries" modifier — and the Map kept whichever row
   * Postgres happened to return last. Which recipe a POS item was costed
   * against was therefore unspecified, and the same day reprocessed could
   * switch between them and move the food line with it.
   *
   * The first fix (2026-09-19) made an ambiguous name refuse to guess at all,
   * which is correct when the POS item's own category doesn't help. But this
   * account is exactly the shape the docblock uses as its example — several
   * recipes really do share a name across categories — and refusing on name
   * alone turned every one of them from "arbitrarily maybe right" into
   * "always UNMAPPED", which is a bigger loss than the bug it replaced: the
   * POS row already carries its own category (`OtterMenuItem.category`), and
   * a name+category pair is exactly the tuple `Recipe` is unique on. Try that
   * exact pair first; only fall back to the name-only map — null when it is
   * still ambiguous even ignoring category — when no recipe shares both.
   */
  const recipeByNameAndCategory = new Map<string, string>()
  const recipeByName = new Map<string, string | null>()
  for (const r of recipes) {
    const key = r.itemName.toLowerCase()
    recipeByNameAndCategory.set(`${key}:::${r.category.toLowerCase()}`, r.id)
    if (recipeByName.has(key)) {
      if (recipeByName.get(key) !== null) {
        console.warn(
          `[cogs] recipe name "${r.itemName}" is used by more than one category on account ${accountId} — ` +
            `the name-only fallback will not guess; matching by category where possible.`
        )
        recipeByName.set(key, null)
      }
      continue
    }
    recipeByName.set(key, r.id)
  }

  const recipeCostCache = new Map<string, Promise<RecipeCostResult | null>>()

  function costFor(recipeId: string): Promise<RecipeCostResult | null> {
    const existing = recipeCostCache.get(recipeId)
    if (existing) return existing
    // Scope ingredient lookups to this store first so per-store COGS reflects
    // this store's actual vendor purchases. Falls back to cross-store latest
    // when this store hasn't bought the ingredient itself.
    //
    // Only a recipe that cannot be costed (it contains itself, or is gone) is
    // "no cost". Anything else is a failed read: it has to fail the day so the
    // day is run again, not book the plate at $0 over a good row.
    const p = computeRecipeCost(recipeId, date, { storeId, io: costs.ioFor(date) }).catch((e: unknown) => {
      if (e instanceof RecipeCycleError || e instanceof RecipeNotFoundError) return null
      throw e
    })
    recipeCostCache.set(recipeId, p)
    return p
  }

  const [subItems, subMappings] = await Promise.all([
    prisma.otterOrderSubItem.findMany({
      where: {
        orderItem: {
          order: {
            storeId,
            referenceTimeLocal: { gte: date, lte: dayEnd },
          },
        },
      },
      select: {
        skuId: true,
        name: true,
        quantity: true,
        subHeader: true,
        orderItem: {
          select: { name: true, quantity: true },
        },
      },
    }),
    prisma.otterSubItemMapping.findMany({
      where: { storeId },
      select: { skuId: true, recipeId: true },
    }),
  ])
  const subRecipeBySku = new Map(subMappings.map((m) => [m.skuId, m.recipeId]))

  const modifierUsageByItem = await buildModifierUsage({
    subItems,
    subRecipeBySku,
    costFor,
  })

  // Only look the beefs up on a day that sold a halal add-on.
  let halalBeef: HalalBeefPrices | null = null
  if ([...modifierUsageByItem.values()].some((m) => (m.halalUses ?? 0) > 0)) {
    const beefs = await prisma.canonicalIngredient.findMany({
      where: { accountId, name: { contains: "ground beef", mode: "insensitive" } },
      select: { id: true, name: true, recipeUnit: true },
    })
    const picked = pickHalalBeefs(beefs)
    if (picked) {
      const [hal, ...regs] = await Promise.all(
        [picked.halal, ...picked.regulars].map((c) => costs.costOf(c.id, date))
      )
      // Different units would make the difference meaningless: skip that beef.
      const regulars = picked.regulars.flatMap((c, i) => {
        const r = regs[i]
        return r && hal && r.unit === hal.unit
          ? [{ id: c.id, unitCost: r.unitCost / r.yieldFactor }]
          : []
      })
      if (hal && regulars.length > 0) {
        halalBeef = { regulars, halalUnitCost: hal.unitCost / hal.yieldFactor }
      }
    }
  }

  const foodRows = await computeFoodCogsRows({
    halalBeef,
    storeId,
    date,
    menuRows,
    mappingByName,
    recipeByNameAndCategory,
    recipeByName,
    modifierUsageByItem,
    costFor,
  })
  const packagingRows = await computePackagingRowsForDay({
    storeId,
    accountId,
    date,
    dayEnd,
    costs,
  })
  const rows = [...foodRows, ...packagingRows]

  // Idempotent write: replace this day's materialized rows by the
  // (storeId, date, itemName, category) unique key. The cleanup is scoped to
  // this exact (storeId, date) and only drops items that are no longer in the
  // new set — bounded to one day, so historical data cannot evaporate.
  // Run as a single transaction so a partial failure can't leave the day in a
  // mixed state (some new rows present, stale rows still around).
  const write = await replaceDailyCogsRowsForDay({
    storeId,
    date,
    rows,
  })

  return {
    rowsUpserted: rows.length,
    rowsDeleted: write.deleted,
    rowsChanged: write.upserted + write.deleted,
  }
}

/** Shape of one order sub-item row as fetched for modifier bucketing. */
type SubItemUsageRow = {
  skuId: string | null
  name: string
  quantity: number | null
  /** Otter's group header ("Upgrade Your Fries"). Tells a pack's fries upgrade from a slider topping. */
  subHeader: string | null
  orderItem: { name: string | null; quantity: number | null } | null
}

/**
 * Bucket one day's order sub-items (modifiers) by parent item name.
 * uses = subItem.quantity × orderItem.quantity ("2× burger + 1× add cheese"
 * = 2 cheese uses) × the pack multiplier: a delivery pack rings a topping once
 * for all of its sliders, so it counts once per slider (`pack-toppings.ts`).
 * Each mapped SKU adds modifierRecipeCost × uses, and a removal credits one
 * slider's worth × uses.
 *
 * `missingMappings` flags dollars that are genuinely unaccounted for: an
 * unmapped SKU, a failed cost walk, or a partial one (some ingredient lines
 * uncostable — computeRecipeCost sets `partial` for those). A recipe that
 * walks to a clean $0 — zero ingredient lines, no override, partial=false —
 * is an INTENTIONAL zero ("Mod: Remove Cheese") and must not flag the
 * parent, or every slider day would read partialCost forever.
 */
export async function buildModifierUsage(input: {
  subItems: SubItemUsageRow[]
  subRecipeBySku: Map<string, string>
  costFor: (recipeId: string) => Promise<RecipeCostResult | null>
}): Promise<Map<string, ModifierUsage>> {
  const { subItems, subRecipeBySku, costFor } = input
  const modifierUsageByItem = new Map<string, ModifierUsage>()

  for (const s of subItems) {
    if (!s.orderItem?.name) continue
    const itemName = s.orderItem.name
    const uses =
      (s.quantity ?? 1) *
      (s.orderItem.quantity ?? 1) *
      packToppingMultiplier(itemName, s.name, s.subHeader)
    if (!isFinite(uses) || uses <= 0) continue

    let bucket = modifierUsageByItem.get(itemName)
    if (!bucket) {
      bucket = { extraLineCost: 0, missingMappings: false, breakdown: [] }
      modifierUsageByItem.set(itemName, bucket)
    }

    const modRecipeId = s.skuId ? subRecipeBySku.get(s.skuId) : undefined
    if (!modRecipeId) {
      bucket.missingMappings = true
      bucket.breakdown.push({
        skuId: s.skuId ?? "(no sku)",
        name: s.name,
        uses,
        unitCost: null,
      })
      continue
    }
    const result = await costFor(modRecipeId)
    if (result && halalSwapFor(result)) {
      // Priced against the parent in `computeFoodCogsRows`, like a removal.
      bucket.halalUses = (bucket.halalUses ?? 0) + uses
      bucket.breakdown.push({ skuId: s.skuId ?? "(no sku)", name: s.name, uses, unitCost: null })
      continue
    }
    const removal = result ? removalMatchFor(result) : null
    if (removal) {
      // Priced against the parent in `computeFoodCogsRows`; its own walk is
      // only the list of what it removes.
      ;(bucket.removals ??= []).push({ match: removal, uses })
      bucket.breakdown.push({ skuId: s.skuId ?? "(no sku)", name: s.name, uses, unitCost: null })
      continue
    }
    const modCost = result?.totalCost ?? 0
    if (!result || result.partial) {
      bucket.missingMappings = true
    }
    // Negative too: a fallback below zero ("Loaded - Cheese & Sauce Only",
    // −$0.07) is a deliberate credit, and `> 0` used to drop it.
    if (modCost !== 0 && isFinite(modCost)) bucket.extraLineCost += modCost * uses
    bucket.breakdown.push({
      skuId: s.skuId ?? "(no sku)",
      name: s.name,
      uses,
      unitCost: result ? modCost : null,
    })
  }

  return modifierUsageByItem
}

export async function computeFoodCogsRows(input: {
  storeId: string
  date: Date
  menuRows: FoodMenuRow[]
  mappingByName: Map<string, string>
  /** `${itemName.toLowerCase()}:::${category.toLowerCase()}` → recipe id — the exact tuple `Recipe` is unique on. Tried before the name-only fallback. */
  recipeByNameAndCategory?: Map<string, string>
  /** null = the name is claimed by more than one recipe (even after trying category), so it resolves to none. */
  recipeByName: Map<string, string | null>
  modifierUsageByItem: Map<string, ModifierUsage>
  costFor: (recipeId: string) => Promise<RecipeCostResult | null>
  /** Beef prices for halal add-ons; null/absent prices every halal add-on at $0. */
  halalBeef?: HalalBeefPrices | null
}): Promise<ComputedRow[]> {
  const {
    storeId,
    date,
    menuRows,
    mappingByName,
    recipeByNameAndCategory,
    recipeByName,
    modifierUsageByItem,
    costFor,
    halalBeef = null,
  } = input

  const itemTotals = new Map<string, { qty: number; rows: number }>()
  for (const row of menuRows) {
    const qty = (row.fpQuantitySold ?? 0) + (row.tpQuantitySold ?? 0)
    const total = itemTotals.get(row.itemName) ?? { qty: 0, rows: 0 }
    total.qty += qty
    total.rows++
    itemTotals.set(row.itemName, total)
  }

  return Promise.all(
    menuRows.map(async (row): Promise<ComputedRow> => {
      const qty = (row.fpQuantitySold ?? 0) + (row.tpQuantitySold ?? 0)
      const revenue = (row.fpTotalSales ?? 0) + (row.tpTotalSales ?? 0)

      const nameKey = row.itemName.toLowerCase()
      const recipeId =
        mappingByName.get(row.itemName) ??
        recipeByNameAndCategory?.get(`${nameKey}:::${row.category.toLowerCase()}`) ??
        recipeByName.get(nameKey) ??
        null

      const mod = modifierUsageByItem.get(row.itemName)
      const totals = itemTotals.get(row.itemName)
      const modifierShare =
        totals && totals.qty > 0
          ? qty / totals.qty
          : totals && totals.rows > 0
            ? 1 / totals.rows
            : 0
      const modLineCost = (mod?.extraLineCost ?? 0) * modifierShare

      if (!recipeId) {
        return {
          storeId,
          date,
          itemName: row.itemName,
          category: row.category,
          recipeId: null,
          qtySold: qty,
          salesRevenue: revenue,
          unitCost: null,
          lineCost: 0,
          status: CogsStatus.UNMAPPED,
          partialCost: false,
          costSource: null,
        }
      }

      const result = await costFor(recipeId)
      const baseUnitCost = result?.totalCost ?? null
      const hasBase = baseUnitCost != null && baseUnitCost > 0
      const baseLineCost = hasBase ? baseUnitCost * qty : 0
      let removalCost = 0
      if (hasBase && result && mod?.removals?.length) {
        for (const r of mod.removals) {
          removalCost += (await removalCreditPerUse(result, r.match, costFor)) * r.uses
        }
        removalCost *= modifierShare
      }
      let halalCost = 0
      if (hasBase && result && mod?.halalUses) {
        const premium = await halalPremiumPerUse(result, halalBeef, costFor)
        if (premium === 0) {
          console.warn(
            `[cogs] halal add-on sold on "${row.itemName}" for store ${storeId} on ` +
              `${date.toISOString().slice(0, 10)} but the halal premium priced to $0 — ` +
              `a beef, its price or the recipe's beef line is missing.`
          )
        }
        halalCost = premium * mod.halalUses * modifierShare
      }
      // Never below zero: credits can only take off what the plate carried.
      const totalLineCost = Math.max(0, baseLineCost + modLineCost + halalCost - removalCost)
      const blendedUnitCost =
        qty > 0 ? totalLineCost / qty : hasBase ? baseUnitCost : null
      const status = hasBase ? CogsStatus.COSTED : CogsStatus.MISSING_COST
      const partialCost =
        !hasBase || (result?.partial ?? false) || (mod?.missingMappings ?? false)
      const costSource = summarizeCostSource(result, hasBase)

      return {
        storeId,
        date,
        itemName: row.itemName,
        category: row.category,
        recipeId,
        qtySold: qty,
        salesRevenue: revenue,
        unitCost: blendedUnitCost,
        lineCost: totalLineCost,
        status,
        partialCost,
        costSource,
      }
    })
  )
}

async function computePackagingRowsForDay(input: {
  storeId: string
  accountId: string
  date: Date
  dayEnd: Date
  costs: RunCosts
}): Promise<ComputedRow[]> {
  const { storeId, accountId, date, dayEnd } = input

  const orders = await prisma.otterOrder.findMany({
    where: {
      storeId,
      referenceTimeLocal: { gte: date, lte: dayEnd },
    },
    select: {
      fulfillmentMode: true,
      items: {
        select: {
          name: true,
          quantity: true,
          subItems: {
            select: {
              name: true,
              quantity: true,
              subHeader: true,
            },
          },
        },
      },
    },
  })

  const costs = await getContainerGroupCosts(accountId, input.costs, date)
  const unitCosts = containerUnitCostMap(costs)
  const counts = emptyContainerCounts()
  for (const order of orders) {
    if (!isTakeawayFulfillmentMode(order.fulfillmentMode)) continue
    const packed = packOrderCostAware(order, unitCosts, PACKAGING_SCENARIO)
    addContainerCounts(counts, packed.counts)
  }

  return (Object.keys(CONTAINER_GROUP_LABELS) as ContainerGroup[])
    .filter((group) => counts[group] > 0)
    .map((group): ComputedRow => {
      const qty = counts[group]
      const unitCost = costs[group].unitCost
      const hasCost = unitCost != null
      return {
        storeId,
        date,
        itemName: `Packaging - ${CONTAINER_GROUP_LABELS[group]}`,
        category: "Packaging",
        recipeId: null,
        qtySold: qty,
        salesRevenue: 0,
        unitCost,
        lineCost: hasCost ? unitCost * qty : 0,
        status: hasCost ? CogsStatus.COSTED : CogsStatus.MISSING_COST,
        partialCost: costs[group].partialCost || !hasCost,
        costSource: hasCost ? "invoice" : null,
      }
    })
}

async function getContainerGroupCosts(
  accountId: string,
  runCosts: RunCosts,
  asOf: Date
): Promise<Record<ContainerGroup, ContainerGroupCost>> {
  const allNames = Object.values(CONTAINER_GROUP_CANONICALS).flat()
  const canonicals = await prisma.canonicalIngredient.findMany({
    where: { accountId, name: { in: allNames } },
    select: { id: true, name: true },
  })
  const canonicalByName = new Map(canonicals.map((c) => [c.name, c.id]))

  // Within a group, canonicals (e.g. medium_6x6 = "hinged" + "bagged") are
  // interchangeable SKUs. Average their per-canonical latest costs unweighted —
  // we don't know which SKU was used per order, and weighting by trailing
  // purchase volume would re-introduce the lag this code path exists to remove.
  const entries = await Promise.all(
    (Object.keys(CONTAINER_GROUP_CANONICALS) as ContainerGroup[]).map(async (group) => {
      const names = CONTAINER_GROUP_CANONICALS[group]
      let totalCost = 0
      let foundCount = 0
      for (const name of names) {
        const id = canonicalByName.get(name)
        if (!id) continue
        const cost = await runCosts.costOf(id, asOf)
        if (cost?.unitCost != null) {
          totalCost += cost.unitCost
          foundCount++
        }
      }
      return [
        group,
        {
          unitCost: foundCount > 0 ? totalCost / foundCount : null,
          partialCost: foundCount < names.length,
        },
      ] as const
    })
  )

  return Object.fromEntries(entries) as Record<ContainerGroup, ContainerGroupCost>
}

async function recomputeDailyPackagingCogsForDay(input: {
  storeId: string
  date: Date
  accountId: string
  costs: RunCosts
}): Promise<{ rowsUpserted: number; rowsDeleted: number; rowsChanged: number; lineCost: number }> {
  const { storeId, accountId, costs } = input
  const date = startOfDayUTC(input.date)
  const dayEnd = new Date(date)
  dayEnd.setUTCHours(23, 59, 59, 999)

  const rows = await computePackagingRowsForDay({
    storeId,
    accountId,
    date,
    dayEnd,
    costs,
  })

  const write = await replaceDailyCogsRowsForDay({
    storeId,
    date,
    rows,
    category: "Packaging",
  })

  return {
    rowsUpserted: rows.length,
    rowsDeleted: write.deleted,
    rowsChanged: write.upserted + write.deleted,
    lineCost: rows.reduce((sum, row) => sum + row.lineCost, 0),
  }
}

export async function recomputePackagingCogsForRange(input: {
  storeId: string
  startDate: Date
  endDate: Date
  accountId: string
}): Promise<{
  daysProcessed: number
  rowsUpserted: number
  rowsDeleted: number
  rowsChanged: number
  lineCost: number
}> {
  const start = startOfDayUTC(input.startDate)
  const end = startOfDayUTC(input.endDate)

  if (start.getTime() > end.getTime()) {
    return { daysProcessed: 0, rowsUpserted: 0, rowsDeleted: 0, rowsChanged: 0, lineCost: 0 }
  }
  const costs = await loadRunCosts({ accountId: input.accountId, storeId: input.storeId, lastDay: end })

  let daysProcessed = 0
  let rowsUpserted = 0
  let rowsDeleted = 0
  let rowsChanged = 0
  let lineCost = 0

  for (
    let cursor = new Date(start);
    cursor.getTime() <= end.getTime();
    cursor = addDaysUTC(cursor, 1)
  ) {
    const result = await recomputeDailyPackagingCogsForDay({
      storeId: input.storeId,
      date: cursor,
      accountId: input.accountId,
      costs,
    })
    daysProcessed++
    rowsUpserted += result.rowsUpserted
    rowsDeleted += result.rowsDeleted
    rowsChanged += result.rowsChanged
    lineCost += result.lineCost
  }

  // Once per run, not per day, and only when a row changed — see the same
  // call in `recomputeDailyCogsForRange` for why the tags are what they are.
  if (rowsChanged > 0) {
    await bustTags(["cogs", ...monthTagsForRange(start, end)])
  }

  return { daysProcessed, rowsUpserted, rowsDeleted, rowsChanged, lineCost }
}

/**
 * Recompute every day in [startDate, endDate] for one store. Days are
 * independent because writes are bounded to a single (storeId, date), so
 * callers can opt into capped concurrency for one-shot backfills.
 */
export async function recomputeDailyCogsForRange(input: {
  storeId: string
  startDate: Date
  endDate: Date
  accountId: string
  dayConcurrency?: number
}): Promise<{ daysProcessed: number; rowsUpserted: number; rowsDeleted: number; rowsChanged: number }> {
  const start = startOfDayUTC(input.startDate)
  const end = startOfDayUTC(input.endDate)
  // Three days at a time: each day is its own bounded transaction over a
  // distinct (storeId, date), so days cannot contend for rows.
  const dayConcurrency = normalizeConcurrency(input.dayConcurrency, DEFAULT_DAY_CONCURRENCY)

  const dates: Date[] = []
  for (
    let cursor = new Date(start);
    cursor.getTime() <= end.getTime();
    cursor = addDaysUTC(cursor, 1)
  ) {
    dates.push(new Date(cursor))
  }

  if (dates.length === 0) return { daysProcessed: 0, rowsUpserted: 0, rowsDeleted: 0, rowsChanged: 0 }

  const costs = await loadRunCosts({ accountId: input.accountId, storeId: input.storeId, lastDay: end })

  const results = await mapWithConcurrency(dates, dayConcurrency, (date) =>
    recomputeDailyCogsForDay({
      storeId: input.storeId,
      date,
      accountId: input.accountId,
      costs,
    })
  )

  // COGS rows had no reader-side cache until `loadCogs` gained one, so this
  // writer never busted anything. Now it says which months it rewrote, the
  // same way the Otter and Harri syncs do, so a cached COGS window for a
  // range this run did not touch survives it. `cogs` is the broad tag for a
  // writer that cannot name its dates; a range recompute always can, but the
  // reader joins both so it stays reachable either way.
  //
  // Only when a row actually changed: the sweep recomputes a whole window
  // every few hours and, now that unchanged rows are not rewritten, most runs
  // change nothing — busting anyway evicted good cached COGS each time.
  const rowsChanged = results.reduce((sum, result) => sum + result.rowsChanged, 0)
  if (rowsChanged > 0) {
    await bustTags(["cogs", ...monthTagsForRange(start, end)])
  }

  return {
    daysProcessed: dates.length,
    rowsUpserted: results.reduce((sum, result) => sum + result.rowsUpserted, 0),
    rowsDeleted: results.reduce((sum, result) => sum + result.rowsDeleted, 0),
    rowsChanged,
  }
}

function addDaysUTC(d: Date, n: number): Date {
  const r = new Date(d)
  r.setUTCDate(r.getUTCDate() + n)
  return r
}

function normalizeConcurrency(value: number | undefined, fallback: number): number {
  if (!Number.isFinite(value) || value == null) return fallback
  return Math.max(1, Math.floor(value))
}

async function mapWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length)
  let nextIndex = 0
  let firstError: unknown = null
  const workerCount = Math.min(normalizeConcurrency(concurrency, 1), items.length)

  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (true) {
        if (firstError != null) return
        const currentIndex = nextIndex
        nextIndex++
        if (currentIndex >= items.length) return
        try {
          results[currentIndex] = await worker(items[currentIndex])
        } catch (err) {
          firstError ??= err
          return
        }
      }
    })
  )

  if (firstError != null) throw firstError
  return results
}

async function replaceDailyCogsRowsForDay(input: {
  storeId: string
  date: Date
  rows: ComputedRow[]
  category?: string
}): Promise<{ upserted: number; deleted: number }> {
  const { storeId, date, rows, category } = input
  const computedAt = new Date()
  const categoryClause =
    category == null
      ? Prisma.empty
      : Prisma.sql`AND d."category" = ${category}`
  const staleRowsClause =
    rows.length === 0
      ? Prisma.empty
      : Prisma.sql`
          AND NOT EXISTS (
            SELECT 1
            FROM (VALUES ${Prisma.join(
              rows.map((r) => Prisma.sql`(${r.itemName}, ${r.category})`)
            )}) AS keep("itemName", "category")
            WHERE keep."itemName" = d."itemName"
              AND keep."category" = d."category"
          )
        `

  return prisma.$transaction(
    async (tx) => {
      let upserted = 0
      if (rows.length > 0) {
        upserted = await tx.$executeRaw(Prisma.sql`
          INSERT INTO "DailyCogsItem" (
            "id",
            "storeId",
            "date",
            "itemName",
            "category",
            "recipeId",
            "qtySold",
            "salesRevenue",
            "unitCost",
            "lineCost",
            "status",
            "partialCost",
            "costSource",
            "computedAt"
          )
          VALUES ${Prisma.join(rows.map((r) => dailyCogsRowSql(r, computedAt)))}
          ON CONFLICT ("storeId", "date", "itemName", "category")
          DO UPDATE SET
            "recipeId" = EXCLUDED."recipeId",
            "qtySold" = EXCLUDED."qtySold",
            "salesRevenue" = EXCLUDED."salesRevenue",
            "unitCost" = EXCLUDED."unitCost",
            "lineCost" = EXCLUDED."lineCost",
            "status" = EXCLUDED."status",
            "partialCost" = EXCLUDED."partialCost",
            "costSource" = EXCLUDED."costSource",
            "computedAt" = EXCLUDED."computedAt"
          -- Only rewrite a row whose figures moved. Every sweep recomputes the
          -- whole window, and rewriting unchanged rows cost 476k row versions
          -- for 21k rows in prod (2026-11-20). computedAt therefore stays at
          -- the last time the row's figures actually changed.
          WHERE (
            "DailyCogsItem"."recipeId", "DailyCogsItem"."qtySold",
            "DailyCogsItem"."salesRevenue", "DailyCogsItem"."unitCost",
            "DailyCogsItem"."lineCost", "DailyCogsItem"."status",
            "DailyCogsItem"."partialCost", "DailyCogsItem"."costSource"
          ) IS DISTINCT FROM (
            EXCLUDED."recipeId", EXCLUDED."qtySold",
            EXCLUDED."salesRevenue", EXCLUDED."unitCost",
            EXCLUDED."lineCost", EXCLUDED."status",
            EXCLUDED."partialCost", EXCLUDED."costSource"
          )
        `)
      }

      const deleted = await tx.$executeRaw(Prisma.sql`
        DELETE FROM "DailyCogsItem" d
        WHERE d."storeId" = ${storeId}
          AND d."date" = ${date}
          ${categoryClause}
          ${staleRowsClause}
      `)
      return { upserted, deleted }
    },
    { timeout: DAILY_COGS_TRANSACTION_TIMEOUT_MS, maxWait: 10_000 }
  )
}

function dailyCogsRowSql(row: ComputedRow, computedAt: Date): Prisma.Sql {
  return Prisma.sql`(
    ${randomUUID()},
    ${row.storeId},
    ${row.date},
    ${row.itemName},
    ${row.category},
    ${row.recipeId},
    ${row.qtySold},
    ${row.salesRevenue},
    ${row.unitCost},
    ${row.lineCost},
    ${row.status}::"CogsStatus",
    ${row.partialCost},
    ${row.costSource},
    ${computedAt}
  )`
}
