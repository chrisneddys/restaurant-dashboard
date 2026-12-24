import { z } from "zod"
import { embed, toVectorLiteral } from "@/lib/chat/embeddings"
import {
  dateRangeSchema,
  parseDateRange,
  resolveStoreIds,
  storeIdsSchema,
  ymd,
} from "./_shared"
import type { ChatTool, ChatToolContext } from "./types"
import { computeRecipeCost, type RecipeCostResult } from "@/lib/recipe-cost"
import { batchRecipeCosts } from "@/lib/recipe-cost-batch"
import { loadShownUnits } from "@/lib/counter/adapters/shown-units"
import { recipeUnitWords } from "@/lib/counter/shown-unit"
import { itemNames } from "./item-words"
import { getItemEconomics, rollUpByRecipe } from "@/lib/counter/item-economics"

/**
 * Recipe tools. Recipes are owner-level (not store-level) — `Recipe.ownerId`
 * is the only scope. The schema's `(ownerId, itemName, category)` unique
 * means a name lookup must qualify by category to be deterministic; when
 * the user gives only a name we return all matches and let the LLM pick.
 *
 * Cost computation is delegated to `computeRecipeCost`, the same shared engine
 * used by recipe pages, menu catalog, and Daily COGS. That keeps chat answers
 * aligned with the app's unit conversion rules (oz → lb, fl oz → gal, etc.).
 */

interface RecipeIngredientPayload {
  id: string
  ingredientName: string | null
  quantity: number
  unit: string
  notes: string | null
  canonicalIngredient: {
    id: string
    name: string
    costPerRecipeUnit: number | null
    recipeUnit: string | null
    defaultUnit: string
  } | null
  componentRecipe: {
    id: string
    itemName: string
  } | null
}

interface RecipePayload {
  id: string
  itemName: string
  category: string
  servingSize: number
  notes: string | null
  foodCostOverride: number | null
  isSellable: boolean
  ingredients: RecipeIngredientPayload[]
}

type RecipeIngredientRow = {
  ingredientId: string | null
  /** What the recipe shows: canonical name, component-recipe name, or the
   *  free-text fallback. */
  name: string
  /** The vendor's own wording, when it differs. */
  invoiceName?: string
  /** "canonical" | "component" | "free-text". */
  source: "canonical" | "component" | "free-text"
  quantity: number
  unit: string
  /** Dollars per `costUnit` when known. */
  unitCost: number | null
  /** What the price is per, as the Ingredients page says it: a sleeve, though the recipe uses one slice. */
  costUnit: string | null
  /** What this much of it costs, when known. */
  lineCost: number | null
  notes: string | null
}

type RecipeResult = {
  recipeId: string
  itemName: string
  category: string
  servingSize: number
  notes: string | null
  isSellable: boolean
  /** Owner-overridden food cost; takes precedence over the computed total. */
  foodCostOverride: number | null
  /** Sum of `lineCost` across rows (component recipes resolved recursively).
   *  Null when any canonical leaf has unknown cost. */
  computedTotalCost: number | null
  /** True when every ingredient row carries a known unitCost. */
  fullyCosted: boolean
  ingredients: RecipeIngredientRow[]
}

const recipeSelect = {
  id: true,
  itemName: true,
  category: true,
  servingSize: true,
  notes: true,
  foodCostOverride: true,
  isSellable: true,
  ingredients: {
    select: {
      id: true,
      ingredientName: true,
      quantity: true,
      unit: true,
      notes: true,
      canonicalIngredient: {
        select: {
          id: true,
          name: true,
          costPerRecipeUnit: true,
          recipeUnit: true,
          defaultUnit: true,
        },
      },
      componentRecipe: {
        select: { id: true, itemName: true },
      },
    },
  },
} as const

async function loadRecipeById(
  ctx: ChatToolContext,
  id: string,
): Promise<RecipePayload | null> {
  return ctx.prisma.recipe.findFirst({
    where: { id, accountId: ctx.accountId },
    select: recipeSelect,
  })
}

function resultCost(result: RecipeCostResult | null): number | null {
  if (!result || result.partial) return null
  return result.totalCost
}

async function shapeRecipe(
  ctx: ChatToolContext,
  r: RecipePayload,
): Promise<RecipeResult> {
  const [cost, unitOf] = await Promise.all([
    computeRecipeCost(r.id).catch(() => null),
    loadShownUnits(ctx.accountId, ctx.prisma),
  ])
  let total = 0
  let allKnown = true
  const rows: RecipeIngredientRow[] = r.ingredients.map((ri, idx) => {
    const costLine = cost?.lines[idx]

    let name: string
    let source: RecipeIngredientRow["source"]
    let unitCost: number | null = null
    let costUnit: string | null = null
    let invoiceName: string | undefined
    let unit = ri.unit
    if (ri.canonicalIngredient) {
      const { id, name: raw, recipeUnit } = ri.canonicalIngredient
      ;({ name, invoiceName } = itemNames(raw))
      source = "canonical"
      unitCost = costLine?.unitCost ?? null
      costUnit = costLine?.costUnit ?? recipeUnit ?? null
      unit = recipeUnitWords({ name: raw, recipeUnit: ri.unit }).one
      if (recipeUnit && costUnit === recipeUnit) {
        const shown = unitOf({ id, name: raw, recipeUnit })
        costUnit = shown.one
        if (unitCost !== null) unitCost *= shown.per
      }
    } else if (ri.componentRecipe) {
      name = ri.componentRecipe.itemName
      source = "component"
      unitCost = costLine?.unitCost ?? null
      costUnit = costLine?.costUnit ?? ri.unit
    } else {
      name = ri.ingredientName ?? "(unnamed)"
      source = "free-text"
    }
    const lineCost = costLine && !costLine.missingCost ? costLine.lineCost : null
    if (lineCost === null) {
      allKnown = false
    } else {
      total += lineCost
    }
    return {
      ingredientId: ri.canonicalIngredient?.id ?? null,
      name,
      ...(invoiceName ? { invoiceName } : {}),
      source,
      quantity: ri.quantity,
      unit,
      unitCost,
      costUnit,
      lineCost,
      notes: ri.notes,
    }
  })
  return {
    recipeId: r.id,
    itemName: r.itemName,
    category: r.category,
    servingSize: r.servingSize,
    notes: r.notes,
    isSellable: r.isSellable,
    foodCostOverride: r.foodCostOverride,
    computedTotalCost: cost && rows.length > 0 && allKnown ? total : null,
    fullyCosted: !!cost && rows.length > 0 && allKnown,
    ingredients: rows,
  }
}

const searchParams = z
  .object({
    query: z
      .string()
      .min(1)
      .describe(
        "Natural-language description of the built recipe (e.g. 'double patty slider', 'milkshake', 'spicy slider'). Vector search — phrasing does not need to match the recipe's exact name.",
      ),
    limit: z.number().int().min(1).max(20).optional().default(10),
  })
  .strict()

type RecipeSearchRow = {
  recipeId: string
  itemName: string
  category: string
  isSellable: boolean
  /** Cosine similarity 0..1 — higher is more relevant. */
  score: number
}

export const searchRecipes: ChatTool<typeof searchParams, RecipeSearchRow[]> = {
  name: "searchRecipes",
  description:
    "Vector search across the owner's built kitchen recipes. Use this only for recipe, ingredient-breakdown, food-cost, or margin questions when the phrasing doesn't exactly match a recipe name. Do not use this for menu price, live menu search, or menu item performance questions; those are searchMenuItems/getMenuPrices/getMenuItemDetails. Returns top hits; pair with getRecipeById to load one in full.",
  parameters: searchParams,
  async execute(args, ctx) {
    const vec = await embed(args.query, { feature: "chat-search", userId: ctx.ownerId })
    const lit = toVectorLiteral(vec)

    const rows = await ctx.prisma.$queryRawUnsafe<
      Array<{
        recipeId: string
        itemName: string
        category: string
        isSellable: boolean
        score: number
      }>
    >(
      `SELECT e."recipeId",
              e."itemName",
              e."category",
              r."isSellable",
              (1 - (e.embedding <=> $1::vector))::float8 AS score
         FROM "RecipeEmbedding" e
         JOIN "Recipe" r ON r.id = e."recipeId"
        WHERE e."accountId" = $2
        ORDER BY e.embedding <=> $1::vector
        LIMIT $3`,
      lit,
      ctx.accountId,
      args.limit ?? 10,
    )

    return rows.map((r) => ({
      recipeId: r.recipeId,
      itemName: r.itemName,
      category: r.category,
      isSellable: r.isSellable,
      score: Number(r.score),
    }))
  },
}

const byNameParams = z
  .object({
    name: z.string().min(1).describe("Exact recipe item name (case-insensitive)."),
    category: z
      .string()
      .min(1)
      .optional()
      .describe(
        "Optional category to disambiguate when two recipes share a name across categories.",
      ),
  })
  .strict()

export const getRecipeByName: ChatTool<typeof byNameParams, RecipeResult | null> = {
  name: "getRecipeByName",
  description:
    "Fetches one recipe by its exact item name (case-insensitive). When a name is ambiguous across categories, pass `category` to narrow it. Use this first when the user asks 'show me the Double Slider recipe', 'what's in the Single Slider', or asks for a named recipe's ingredient cost breakdown. If it returns null, then use searchRecipes and getRecipeById.",
  parameters: byNameParams,
  async execute(args, ctx) {
    const matches = await ctx.prisma.recipe.findMany({
      where: {
        accountId: ctx.accountId,
        itemName: { equals: args.name, mode: "insensitive" },
        ...(args.category
          ? { category: { equals: args.category, mode: "insensitive" } }
          : {}),
      },
      select: recipeSelect,
      take: 2,
    })
    if (matches.length === 0) return null
    return shapeRecipe(ctx, matches[0]!)
  },
}

const byIdParams = z
  .object({
    id: z.string().min(1).describe("The Recipe id (cuid)."),
  })
  .strict()

export const getRecipeById: ChatTool<typeof byIdParams, RecipeResult | null> = {
  name: "getRecipeById",
  description:
    "Fetches one recipe by id with its ingredient breakdown and computed total food cost. Component sub-recipes are resolved recursively (depth ≤ 5). Honors `foodCostOverride` when set. Returns null when the recipe isn't owned by the caller.",
  parameters: byIdParams,
  async execute(args, ctx) {
    const r = await loadRecipeById(ctx, args.id)
    return r ? shapeRecipe(ctx, r) : null
  },
}

/** The last millisecond of a `YYYY-MM-DD` day: the rollup includes it whole, orders carry a time. */
const endOfDay = (d: Date) => new Date(d.getTime() + 86_400_000 - 1)

const marginParams = z
  .object({
    recipeId: z.string().min(1).describe("The Recipe id whose margin to compute."),
    storeIds: storeIdsSchema,
    dateRange: dateRangeSchema
      .optional()
      .describe("Optional sales window. Defaults to the last 30 days."),
  })
  .strict()

type MenuMarginResult = {
  recipeId: string
  itemName: string
  category: string
  /** Plate cost COGS booked for the window's costed sales (`item-economics.ts`);
   *  with none, the recipe walk at today's prices. Null when unknown. */
  recipeCost: number | null
  /** What a plate collected after discounts — collected revenue over units. */
  avgSellingPrice: number | null
  marginDollars: number | null
  marginPct: number | null
  qtySold: number
  totalRevenue: number
  dateRange: { from: string; to: string }
  /** Otter item names mapped to this recipe via OtterItemMapping. Empty when
   *  no mapping exists (the message will say so). */
  mappedOtterItems: string[]
  /** Human-readable note when math is incomplete. */
  note: string | null
}

export const getMenuMargin: ChatTool<typeof marginParams, MenuMarginResult> = {
  name: "getMenuMargin",
  description:
    "Computes the margin on one Recipe by joining its Otter item mappings (OtterItemMapping → OtterMenuItem aggregates). Returns recipe cost, average implied selling price, and margin in dollars + percent across the date window. Use this for 'what's the margin on the Double Slider?' / 'how profitable is Loaded Fries?'. Returns a clear note when the recipe has no Otter mapping or no sales in the window.",
  parameters: marginParams,
  async execute(args, ctx) {
    const storeIds = await resolveStoreIds(ctx, args.storeIds)
    const range = args.dateRange
      ? parseDateRange(args.dateRange)
      : (() => {
          const to = new Date()
          const from = new Date(to.getTime() - 30 * 24 * 60 * 60 * 1000)
          return { from, to }
        })()

    const recipe = await ctx.prisma.recipe.findFirst({
      where: { id: args.recipeId, accountId: ctx.accountId },
      select: { id: true, itemName: true, category: true, foodCostOverride: true },
    })
    if (!recipe) {
      return {
        recipeId: args.recipeId,
        itemName: "",
        category: "",
        recipeCost: null,
        avgSellingPrice: null,
        marginDollars: null,
        marginPct: null,
        qtySold: 0,
        totalRevenue: 0,
        dateRange: { from: ymd(range.from), to: ymd(range.to) },
        mappedOtterItems: [],
        note: "Recipe not found or not owned by this user.",
      }
    }

    const recipeCost = resultCost(await computeRecipeCost(recipe.id).catch(() => null))

    const mappings = await ctx.prisma.otterItemMapping.findMany({
      where: { recipeId: recipe.id, storeId: { in: storeIds } },
      select: { otterItemName: true, storeId: true },
    })

    if (mappings.length === 0) {
      return {
        recipeId: recipe.id,
        itemName: recipe.itemName,
        category: recipe.category,
        recipeCost,
        avgSellingPrice: null,
        marginDollars: null,
        marginPct: null,
        qtySold: 0,
        totalRevenue: 0,
        dateRange: { from: ymd(range.from), to: ymd(range.to) },
        mappedOtterItems: [],
        note: "No Otter item mapping for this recipe — connect it in the menu mapper to compute margin.",
      }
    }

    const mappedNames = Array.from(new Set(mappings.map((m) => m.otterItemName)))
    // The shared per-item definition (`item-economics.ts`): units and what they
    // COLLECTED after discounts, the plate cost COGS booked, and the margin
    // between them — the same figures the recipe's own page prints. The price
    // is collected over units (weighted), not a mean of line prices.
    const { items } = await getItemEconomics({
      accountId: ctx.accountId,
      storeIds,
      startDate: range.from,
      endDate: args.dateRange ? endOfDay(range.to) : range.to,
      db: ctx.prisma,
    })
    const econ = rollUpByRecipe(items.values()).get(recipe.id) ?? null
    const qty = econ?.units ?? 0
    const revenue = econ?.collected ?? 0

    if (qty === 0) {
      return {
        recipeId: recipe.id,
        itemName: recipe.itemName,
        category: recipe.category,
        recipeCost,
        avgSellingPrice: null,
        marginDollars: null,
        marginPct: null,
        qtySold: 0,
        totalRevenue: 0,
        dateRange: { from: ymd(range.from), to: ymd(range.to) },
        mappedOtterItems: mappedNames,
        note: "No sales in the date window.",
      }
    }

    const avgSellingPrice = revenue / qty
    // Booked where it sold costed; otherwise there is no margin to state.
    const booked = econ?.plateCost ?? null
    const marginDollars =
      econ?.marginDollars != null && econ.costed && econ.costed.units > 0
        ? econ.marginDollars / econ.costed.units
        : null
    const marginPct = econ?.marginPct ?? null

    return {
      recipeId: recipe.id,
      itemName: recipe.itemName,
      category: recipe.category,
      recipeCost: booked ?? recipeCost,
      avgSellingPrice,
      marginDollars,
      marginPct,
      qtySold: qty,
      totalRevenue: revenue,
      dateRange: { from: ymd(range.from), to: ymd(range.to) },
      mappedOtterItems: mappedNames,
      note:
        booked !== null
          ? "Selling price is what customers paid after discounts; recipe cost is the plate cost COGS booked for these sales."
          : recipeCost === null
            ? "Selling price computed; recipe cost unknown (some ingredients lack a costPerRecipeUnit)."
            : "Selling price computed; no costed sales in the window, so no margin — recipe cost shown is at today's prices.",
    }
  },
}

const rankParams = z
  .object({
    by: z
      .enum(["cost", "margin"])
      .describe(
        "Rank dimension. 'cost' ranks by computed recipe food cost (no sales required). 'margin' ranks by implied margin in dollars and requires Otter mappings + sales in the date window.",
      ),
    direction: z.enum(["asc", "desc"]).optional().default("desc"),
    limit: z.number().int().min(1).max(50).optional().default(10),
    storeIds: storeIdsSchema,
    dateRange: dateRangeSchema
      .optional()
      .describe("Sales window for margin ranking. Defaults to last 30 days. Ignored when by='cost'."),
  })
  .strict()

type RankRecipesRow = {
  recipeId: string
  itemName: string
  category: string
  recipeCost: number | null
  avgSellingPrice: number | null
  marginDollars: number | null
  marginPct: number | null
  qtySold: number
}

export const rankRecipes: ChatTool<typeof rankParams, RankRecipesRow[]> = {
  name: "rankRecipes",
  description:
    "Ranks the owner's recipes by computed food cost or by margin. Use this for 'highest-cost recipes' / 'lowest-margin items' / 'most expensive things to make'. Margin mode requires recipes to have an OtterItemMapping with sales in the window — recipes without mappings are dropped.",
  parameters: rankParams,
  async execute(args, ctx) {
    const storeIds = await resolveStoreIds(ctx, args.storeIds)
    const recipes = await ctx.prisma.recipe.findMany({
      where: { accountId: ctx.accountId, isSellable: true },
      select: { id: true, itemName: true, category: true },
    })

    /*
     * ONE BATCHED WALK, NOT ONE WALK PER RECIPE.
     *
     * This was `for (const r of recipes) await computeRecipeCost(r.id)`, and
     * `computeRecipeCost` opens a fresh memo per call: it re-fetches the
     * recipe, then issues one canonical-cost query per ingredient, serially,
     * against a remote database. Measured on this account — 41 sellable
     * recipes — that loop took **57.2 seconds**, against a `maxDuration` of
     * 60 for the whole chat turn. Ranking recipes did not merely feel slow;
     * it consumed the entire request budget and left nothing for the model,
     * so "which item has the worst margin?" routinely died at the cap.
     *
     * `batchRecipeCosts` is the function every other listing surface already
     * uses (recipes, ingredient, product-usage, orders, food-cost forecast).
     * It costs the whole account's graph in a bounded number of queries and
     * shares one memo, so a component recipe is priced once rather than once
     * per parent. Same `computeIngredientLineCost`, same `foodCostOverride`
     * handling, same partial semantics — a figure here cannot disagree with
     * the one the Recipes page prints, which is the rule in CLAUDE.md.
     *
     * `partial` maps to null exactly as `resultCost` did, so a recipe whose
     * cost is not fully known is still dropped from a cost ranking rather
     * than ranked on an understated number.
     */
    const batched = await batchRecipeCosts(ctx.accountId)
    const costs = new Map<string, number | null>()
    for (const r of recipes) {
      const c = batched.get(r.id)
      costs.set(r.id, !c || c.partial ? null : c.totalCost)
    }

    if (args.by === "cost") {
      const rows: RankRecipesRow[] = recipes
        .map((r) => ({
          recipeId: r.id,
          itemName: r.itemName,
          category: r.category,
          recipeCost: costs.get(r.id) ?? null,
          avgSellingPrice: null,
          marginDollars: null,
          marginPct: null,
          qtySold: 0,
        }))
        .filter((r) => r.recipeCost !== null)
      rows.sort((a, b) => {
        const av = a.recipeCost ?? 0
        const bv = b.recipeCost ?? 0
        return args.direction === "asc" ? av - bv : bv - av
      })
      return rows.slice(0, args.limit ?? 10)
    }

    // margin mode
    const range = args.dateRange
      ? parseDateRange(args.dateRange)
      : (() => {
          const to = new Date()
          const from = new Date(to.getTime() - 30 * 24 * 60 * 60 * 1000)
          return { from, to }
        })()

    // The shared per-item definition (`item-economics.ts`), rolled up by the
    // recipe COGS booked each item against: units, what they COLLECTED after
    // discounts, the booked plate cost, and the margin between them — the
    // figures the Recipes page prints. A recipe that did not sell is dropped,
    // as before; one that sold uncosted keeps its row with a null margin.
    const { items } = await getItemEconomics({
      accountId: ctx.accountId,
      storeIds,
      startDate: range.from,
      endDate: args.dateRange ? endOfDay(range.to) : range.to,
      db: ctx.prisma,
    })
    const byRecipe = rollUpByRecipe(items.values())

    const rows: RankRecipesRow[] = []
    for (const r of recipes) {
      const e = byRecipe.get(r.id)
      if (!e || e.units === 0) continue
      const avgPrice = e.collected / e.units
      const marginDollars =
        e.marginDollars !== null && e.costed && e.costed.units > 0
          ? e.marginDollars / e.costed.units
          : null
      rows.push({
        recipeId: r.id,
        itemName: r.itemName,
        category: r.category,
        recipeCost: e.plateCost ?? costs.get(r.id) ?? null,
        avgSellingPrice: avgPrice,
        marginDollars,
        marginPct: e.marginPct,
        qtySold: e.units,
      })
    }
    rows.sort((a, b) => {
      const av = a.marginDollars ?? Number.NEGATIVE_INFINITY
      const bv = b.marginDollars ?? Number.NEGATIVE_INFINITY
      return args.direction === "asc" ? av - bv : bv - av
    })
    return rows.slice(0, args.limit ?? 10)
  },
}

const byCategoryParams = z
  .object({
    category: z
      .string()
      .min(1)
      .describe("Recipe category (case-insensitive). E.g. 'A La Carte', 'Sides', 'Shakes', 'Combos'."),
    sellableOnly: z.boolean().optional().default(true),
  })
  .strict()

type RecipeByCategoryRow = {
  recipeId: string
  itemName: string
  category: string
  isSellable: boolean
  servingSize: number
  ingredientCount: number
}

export const listRecipesByCategory: ChatTool<typeof byCategoryParams, RecipeByCategoryRow[]> = {
  name: "listRecipesByCategory",
  description:
    "Lists every recipe in a given category. Use this for 'show me my slider combos' / 'list all sides' / 'what shakes do we have'. By default returns sellable items only; pass sellableOnly=false to include sub-recipes / components.",
  parameters: byCategoryParams,
  async execute(args, ctx) {
    const rows = await ctx.prisma.recipe.findMany({
      where: {
        accountId: ctx.accountId,
        category: { equals: args.category, mode: "insensitive" },
        ...(args.sellableOnly === false ? {} : { isSellable: true }),
      },
      select: {
        id: true,
        itemName: true,
        category: true,
        isSellable: true,
        servingSize: true,
        _count: { select: { ingredients: true } },
      },
      orderBy: { itemName: "asc" },
    })
    return rows.map((r) => ({
      recipeId: r.id,
      itemName: r.itemName,
      category: r.category,
      isSellable: r.isSellable,
      servingSize: r.servingSize,
      ingredientCount: r._count.ingredients,
    }))
  },
}
