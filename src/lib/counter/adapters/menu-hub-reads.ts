import { linkedAddOnNames } from "@/lib/counter/adapters/linked-add-ons"
import { prisma } from "@/lib/prisma"
import { getItemEconomics, menuMargin, type ItemEconomics, type MenuMargin } from "@/lib/counter/item-economics"
import { batchRecipeCosts } from "@/lib/recipe-cost"
import { loadAddOnUses, type AddOnUses } from "@/lib/counter/adapters/add-on-uses"
import type { AddOnRecipe } from "@/lib/counter/add-ons"
import {
  SAVED_OPEN_TTL,
  savedRangeRead,
  savedSpan,
  type SavedSpan,
} from "@/lib/counter/adapters/saved-range-read"

/**
 * The Menu hub's database reads, and how they are saved (`adapters/menu-hub.ts`
 * builds the sections from them).
 *
 * ## Saved under a version (`./saved-range-read`)
 *
 * Every table these read is in `FIGURE_MODELS` (`@/lib/cache/closed-range`):
 * the POS menu rollup (`OtterMenuItem`) and its mappings, `DailyCogsItem`, the
 * order feed (`OtterOrder`/`OtterOrderItem`/`OtterOrderSubItem`, for the
 * discounts and add-on uses), `Store`, and the recipes and everything their
 * walk prices from (`Recipe`, `RecipeIngredient`, `CanonicalIngredient`,
 * `Invoice`, `InvoiceLineItem`, `IngredientSkuMatch`, `IngredientAlias`). So
 * each load is saved by `savedRangeRead` under the version of the span the page
 * reads (the range and its comparison window), and a write to any of them
 * retires it. Until then a look is one MGET and three GETs instead of 13-14
 * queries. The span is the same for all three loads, so the version is read
 * once per render.
 *
 * The discounts inside `getItemEconomics` keep their own tagged cache; inside
 * a saved load that read is keyed by its version too (`runInVersionedSave`),
 * so it cannot pin last hour's discount share under a new version.
 *
 * ## Shapes, all JSON
 *
 * Every payload here is plain objects, arrays, strings, numbers, booleans and
 * nulls, and the comparison is wrapped (`{ before }`) so "no comparison" is
 * saved too. Bump `MENU_HUB_SHAPE` with any change to what a payload holds or
 * means, so a deploy never reads a payload the old code saved.
 */

/**
 * 1: the first saved Menu hub reads (counts, before, add-ons).
 * 2: the scheme moved to `saved-range-read.ts`, with nested tagged reads
 *    versioned too; a v1 entry may hold a discount share from before a write.
 * 3: an add-on with a recipe under another spelling counts as having one.
 */
export const MENU_HUB_SHAPE = 3

/** Ten minutes: the backstop for an unseen write to a range that includes today. */
export const MENU_HUB_OPEN_TTL = SAVED_OPEN_TTL

/** The days a page's reads cover: the range and any comparison window, end to end. */
export type MenuHubSpan = SavedSpan

export function menuHubSpan(
  startDate: Date,
  endDate: Date,
  windows: ReadonlyArray<{ startDate: Date; endDate: Date }> | null,
): MenuHubSpan {
  return savedSpan(startDate, endDate, windows)
}

/** Run `read`, saved under the span's version (see `savedRangeRead`). */
export function savedMenuHubRead<T>(
  load: string,
  scope: Record<string, unknown>,
  span: MenuHubSpan,
  read: () => Promise<T>,
): Promise<T> {
  return savedRangeRead(`menuhub:v${MENU_HUB_SHAPE}:${load}`, scope, span, read)
}

/* ------------------------------------------------------------------------ */
/* The reads                                                                */
/* ------------------------------------------------------------------------ */

/** The range's own counts and economics: everything but the comparison. */
export interface MenuNow {
  items: number
  categories: Array<{ category: string; items: number }>
  /** Items the POS emitted under more than one category in the window. */
  multiCategory: number
  /** Items that are ONLY ever uncategorized — the real gap, not the duplicates. */
  onlyUncategorized: number
  unmappedItems: number
  modifiers: number
  unmappedModifiers: number
  /** `menuMargin` — see `item-economics.ts`. */
  menu: MenuMargin
  /** Every item's economics in the range, for the plain answer's rankings. */
  economics: ItemEconomics[]
}

/**
 * Load and fold the range's menu. `storeIds` must already be the account's
 * (`getScopedStores`); the economics re-check them against `accountId`.
 *
 * The sold items and the modifiers are ONE grouped read of `OtterMenuItem`:
 * distinct (item, category, modifier?) triples, grouped in Postgres. It used
 * to be two `findMany({ distinct })` calls, and Prisma applies `distinct` in
 * memory (no `nativeDistinct`), so each fetched every store-day row in the
 * range and threw nearly all of them away.
 */
export async function loadMenuNow(
  accountId: string,
  storeIds: string[],
  startDate: Date,
  endDate: Date,
): Promise<MenuNow> {
  const where = { storeId: { in: storeIds }, date: { gte: startDate, lte: endDate } }
  const [triples, mappedItems, mappedMods, economics] = await Promise.all([
    prisma.otterMenuItem.groupBy({
      by: ["itemName", "category", "isModifier"],
      where,
    }),
    prisma.otterItemMapping.findMany({
      where: { storeId: { in: storeIds } },
      select: { otterItemName: true },
    }),
    prisma.otterSubItemMapping.findMany({
      where: { storeId: { in: storeIds } },
      select: { otterSubItemName: true, skuId: true },
    }),
    getItemEconomics({ accountId, storeIds, startDate, endDate }),
  ])

  // One row per (itemName, category), so an item sold under two categories is
  // one item and two category rows. The item COUNT dedupes by name; the ring
  // counts what each category carries.
  const sold = triples.filter((t) => !t.isModifier)
  const modNames = new Set(triples.filter((t) => t.isModifier).map((t) => t.itemName))

  const mappedItemNames = new Set(mappedItems.map((m) => m.otterItemName))
  const mappedModNames = new Set(await linkedAddOnNames(mappedMods, [...modNames]))

  const names = new Set(sold.map((s) => s.itemName))
  const byCategory = new Map<string, Set<string>>()
  for (const s of sold) {
    // A blank category is "Uncategorized" and is drawn as its own slice, never
    // folded away — measured, it is the SECOND largest category on this menu
    // at 11 of 61 items, and a ring that hides its own biggest data gap is
    // decoration rather than a reading.
    const key = s.category?.trim() ? s.category : "Uncategorized"
    const set = byCategory.get(key) ?? new Set<string>()
    set.add(s.itemName)
    byCategory.set(key, set)
  }

  // 7 items in the measured window carry two categories, and FIVE of those
  // pair a real category with "Uncategorized" — the POS emits the same item
  // sometimes with a category and sometimes without. So the Uncategorized
  // slice is not 11 uncategorised items; it is 11 rows, six of which are the
  // only home their item has. Both numbers go in the note, because "11 items
  // have no category" would overstate the gap by nearly half.
  const catsPerItem = new Map<string, Set<string>>()
  for (const s of sold) {
    const key = s.category?.trim() ? s.category : "Uncategorized"
    const set = catsPerItem.get(s.itemName) ?? new Set<string>()
    set.add(key)
    catsPerItem.set(s.itemName, set)
  }
  const multiCategory = [...catsPerItem.values()].filter((v) => v.size > 1).length
  const onlyUncategorized = [...catsPerItem.values()].filter(
    (v) => v.size === 1 && v.has("Uncategorized"),
  ).length

  return {
    items: names.size,
    multiCategory,
    onlyUncategorized,
    categories: [...byCategory.entries()]
      .map(([category, set]) => ({ category, items: set.size }))
      .sort((a, b) => b.items - a.items || a.category.localeCompare(b.category)),
    unmappedItems: [...names].filter((n) => !mappedItemNames.has(n)).length,
    modifiers: modNames.size,
    unmappedModifiers: [...modNames].filter((n) => !mappedModNames.has(n)).length,
    menu: economics.menu,
    economics: [...economics.items.values()],
  }
}

/**
 * `menuMargin` over the comparison window(s), through the same economics
 * function, so the kept share now and before are the one rule applied twice.
 * Wrapped, so "no costed items before" is a value that can be saved.
 */
export async function loadMenuBefore(
  accountId: string,
  storeIds: string[],
  windows: ReadonlyArray<{ startDate: Date; endDate: Date }>,
): Promise<{ before: MenuMargin | null }> {
  const all = await Promise.all(
    windows.map((w) =>
      getItemEconomics({ accountId, storeIds, startDate: w.startDate, endDate: w.endDate }),
    ),
  )
  const items = all.flatMap((e) => [...e.items.values()])
  return { before: items.length > 0 ? menuMargin(items) : null }
}

/**
 * What the topping board needs beyond the counts: every recipe's walk at
 * today's prices and how often each add-on was rung.
 */
export async function loadAddOnRecipes(
  accountId: string,
  storeIds: string[],
  startDate: Date,
  endDate: Date,
  /** The uses, when the caller already has them on the way. */
  counted?: Promise<AddOnUses>,
): Promise<{ recipes: AddOnRecipe[]; unmappedUses: number }> {
  const [recipes, costs, uses] = await Promise.all([
    prisma.recipe.findMany({
      where: { accountId },
      select: { id: true, itemName: true, category: true, foodCostOverride: true, _count: { select: { ingredients: true } } },
    }),
    batchRecipeCosts(accountId),
    counted ?? loadAddOnUses(storeIds, startDate, endDate),
  ])
  return {
    recipes: recipes.map((r) => {
      const c = costs.get(r.id)
      return {
        id: r.id,
        name: r.itemName,
        category: r.category,
        lines: r._count.ingredients,
        cost: c ? c.totalCost : null,
        partial: c?.partial ?? false,
        emptyWalk: c?.emptyWalk ?? false,
        blank: r._count.ingredients === 0 && r.foodCostOverride === null,
        uses: uses.byRecipe.get(r.id) ?? 0,
      }
    }),
    unmappedUses: uses.unmapped,
  }
}
