import { fmtQty, showQty, type Layer } from "@/lib/counter/count-layers"
import { businessDay } from "@/lib/counter/business-date"
import { ALL_STORES_SCOPE, listWords, singular } from "@/lib/counter/bought-vs-sold-words"
import { convertQty } from "@/lib/inventory/usage-math"
import { packToppingMultiplier } from "@/lib/pack-toppings"
import { removalWord, removalWordPattern } from "@/lib/removal-words"
import { resolveYieldQuantity } from "@/lib/unit-conversion"

/**
 * Bought versus sold: the one module that owns the question "does what we
 * bought match what the stores sold?" for a span of inventory weeks.
 *
 * Per item on the inventory list:
 *
 *   used  = opening inventory + bought − closing inventory
 *   gap   = used − sold
 *
 * `bought` is invoice lines matched to the ingredient. `sold` is what the
 * orders needed by the recipes: every order line and every add-on on every
 * channel, read from the orders themselves. The older inventory engine
 * (`inventory/store-inventory-context.ts`) reads daily item totals by name,
 * which carry no add-ons, so it never saw a topping, an extra patty, a
 * "Remove Cheese" or a cancelled order. This module does not use it.
 *
 * WHAT KIND OF COMPARISON A ROW IS (`BvsRow.kind`) is decided here, not on the
 * page, because it is what stops a delivery date being read as waste:
 *
 *  - "gap": an inventory at both ends. used − sold, in dollars, ranked.
 *  - "four_weeks": no inventories, four weeks added together. Bought against
 *    sold, in dollars, and said to be exactly that: not what is missing.
 *  - "week": no inventories, one week. Bought and sold are shown and NO
 *    difference is given. Bought is by the date on the bill, and one delivery
 *    (about 480 lb of beef) either side of Monday moves a week by hundreds of
 *    dollars: Hollywood beef read −281 lb one week and +281 lb the next.
 *  - "unknown": bought or sold is not known. Never a number.
 *
 * The rules for sold, all settled by the owner:
 *  - an add-on's use is its own recipe, once per line × the item's quantity;
 *  - on a delivery pack a topping counts once per slider (`pack-toppings.ts`);
 *  - "Remove …" / "No …" takes one slider's worth of that ingredient off;
 *  - a cancelled order uses no food.
 *  - a halal add-on swaps beef one for one (owner, 2026-12-09): one slider's
 *    regular beef comes off the item it was rung on and the same amount goes
 *    to halal beef, times the add-on's uses after the pack rule. Otter sends
 *    "Halal Meat" once per slider and "Make them Halal" once per pack, which
 *    `pack-toppings.ts` turns into one use per slider, so uses are sliders.
 *    The limit: the swap is per add-on line, not per slider's patties. A
 *    "Make it a Triple" rung on a halal slider is not looked at here, so the
 *    swap takes the parent recipe's beef as written.
 *    Uses are also counted (`Expected.halalUses`).
 *
 * Staff meals, comps and remakes are not recorded anywhere, so they sit
 * inside the gap.
 *
 * Everything here is arithmetic on rows the adapter loaded
 * (`adapters/bought-vs-sold.ts`); nothing in this file reads the database.
 */

/** Otter's status for an order that was cancelled. */
export const CANCELED_STATUS = "OFO_STATUS_CANCELED"

/** The inventory week turns over at 4:00 am, so one taken after close belongs to the day before. */
const TURNOVER_MS = 4 * 60 * 60 * 1000

/** Bought against sold with no inventories is only given a difference over this many weeks or more. */
export const FLOW_WEEKS = 4

// ---------------------------------------------------------------------------
// Recipes → what one sale uses
// ---------------------------------------------------------------------------

type RecipeLine = {
  quantity: number
  unit: string
  canonicalIngredientId: string | null
  componentRecipeId: string | null
}
export type RecipeEntry = {
  name: string
  lines: RecipeLine[]
  /** How many of `yieldUnit` one batch of the lines makes. 1 when left out. */
  servingSize?: number
  /** The unit `servingSize` is in. Null or left out = portions. */
  yieldUnit?: string | null
}
export type RecipeBook = Map<string, RecipeEntry>

/** An item on the inventory list. `unit` is the recipe unit every amount is kept in. */
export type TrackedItem = {
  ingredientId: string
  /** The invoice name ("ground beef 73/27 halal creekstone"). */
  rawName: string
  unit: string
}

/** Ingredient id → amount, in that ingredient's recipe unit. */
export type Use = Map<string, number>

function addUse(into: Use, from: Use, times = 1): void {
  for (const [id, q] of from) into.set(id, (into.get(id) ?? 0) + q * times)
}

export type Modifier =
  | { kind: "add" }
  /** Takes these ingredients off the item it is rung on. */
  | { kind: "remove"; ids: ReadonlySet<string> }
  /** Moves the item's `from` ingredients to `to`, amount for amount. */
  | { kind: "swap"; from: ReadonlySet<string>; to: string; toUnit: string; fromUnits: ReadonlyMap<string, string> }

export type UseBook = {
  /** Everything ONE of what the recipe yields uses, sub-recipes included. */
  full: (recipeId: string) => Use
  /** One slider's worth of `ids` on this recipe: what a removal takes off. */
  takeOff: (recipeId: string, ids: ReadonlySet<string>) => Use
  modifier: (recipeId: string) => Modifier
  /** Tracked ingredients some recipe reaches. */
  reached: ReadonlySet<string>
  /**
   * Tracked ingredients with a recipe line that could not be turned into the
   * item's unit (or into its batch's yield unit). Their sold figure would be
   * short by an unknown amount, so it is not given.
   */
  unconverted: ReadonlySet<string>
}

const servings = (r: RecipeEntry | undefined) =>
  r && r.servingSize !== undefined && Number.isFinite(r.servingSize) && r.servingSize > 0 ? r.servingSize : 1

/**
 * The same walk `recipe-cost.ts` prices, in amounts instead of dollars:
 * a recipe's lines make one BATCH, and one of what it yields is the batch
 * divided by `servingSize`; a line that draws on a sub-recipe is turned into
 * the sub-recipe's yield unit by the shared `resolveYieldQuantity`, counted as
 * servings when the sub-recipe yields portions, and refused when it yields a
 * measure the line cannot be turned into. A refused or unconvertible line is
 * never skipped quietly: the ingredients behind it land in `unconverted`.
 * `tests/lib/counter/bought-vs-sold.test.ts` holds the two walks together on
 * a batch recipe.
 */
export function buildUseBook(recipes: RecipeBook, items: ReadonlyArray<TrackedItem>): UseBook {
  const unitOf = new Map(items.map((i) => [i.ingredientId, i.unit]))
  const direct = new Map<string, Use>()
  const full = new Map<string, { use: Use; bad: Set<string> }>()
  const badDirect = new Map<string, Set<string>>()

  /** The recipe's own ingredient lines, for the whole batch. */
  const directOf = (recipeId: string): Use => {
    let u = direct.get(recipeId)
    if (u) return u
    u = new Map()
    const bad = new Set<string>()
    for (const l of recipes.get(recipeId)?.lines ?? []) {
      const unit = l.canonicalIngredientId ? unitOf.get(l.canonicalIngredientId) : undefined
      if (!l.canonicalIngredientId || unit === undefined) continue
      const q = convertQty(l.quantity, l.unit, unit)
      if (q == null) bad.add(l.canonicalIngredientId)
      else u.set(l.canonicalIngredientId, (u.get(l.canonicalIngredientId) ?? 0) + q)
    }
    direct.set(recipeId, u)
    badDirect.set(recipeId, bad)
    return u
  }

  const fullOf = (recipeId: string, stack: string[] = []): { use: Use; bad: Set<string> } => {
    const done = full.get(recipeId)
    if (done) return done
    const batch: Use = new Map()
    const bad = new Set<string>()
    // A recipe that contains itself uses nothing through that loop.
    if (stack.includes(recipeId)) return { use: batch, bad }
    const recipe = recipes.get(recipeId)
    addUse(batch, directOf(recipeId))
    for (const id of badDirect.get(recipeId) ?? []) bad.add(id)
    for (const l of recipe?.lines ?? []) {
      if (!l.componentRecipeId) continue
      const sub = recipes.get(l.componentRecipeId)
      const inner = fullOf(l.componentRecipeId, [...stack, recipeId])
      for (const id of inner.bad) bad.add(id)
      const resolved = resolveYieldQuantity({ quantity: l.quantity, unit: l.unit, yieldUnit: sub?.yieldUnit })
      const qty = resolved == null && !sub?.yieldUnit ? l.quantity : resolved
      if (qty == null) {
        // "2 oz" of a batch measured in trays: how much is not known.
        for (const id of inner.use.keys()) bad.add(id)
        continue
      }
      addUse(batch, inner.use, qty)
    }
    const one: Use = new Map()
    addUse(one, batch, 1 / servings(recipe))
    const out = { use: one, bad }
    if (stack.length === 0) full.set(recipeId, out)
    return out
  }

  /**
   * The recipe's own matching lines when it has them (a Double Slider's two
   * slices), per one of what it yields. When it has none, the first
   * sub-recipe that does, counted once: a combo rings "Remove Cheese" once per
   * slider, so one use is one slider's cheese. The same walk food cost prices
   * (`removalCreditPerUse`).
   */
  const takeOff = (recipeId: string, ids: ReadonlySet<string>, depth = 0): Use => {
    const own: Use = new Map()
    const per = servings(recipes.get(recipeId))
    for (const [id, q] of directOf(recipeId)) if (ids.has(id) && q > 0) own.set(id, q / per)
    if (own.size > 0 || depth >= 3) return own
    for (const l of recipes.get(recipeId)?.lines ?? []) {
      if (!l.componentRecipeId) continue
      const sub = takeOff(l.componentRecipeId, ids, depth + 1)
      if (sub.size > 0) return sub
    }
    return own
  }

  // The halal item is kept out of `from` by its name containing "halal".
  const regularBeef = items.filter((i) => /ground beef/i.test(i.rawName) && !/halal/i.test(i.rawName))
  const halalBeef = items.find((i) => /ground beef.*halal/i.test(i.rawName))
  const halalSwap: Modifier | null =
    regularBeef.length > 0 && halalBeef
      ? {
          kind: "swap",
          from: new Set(regularBeef.map((i) => i.ingredientId)),
          to: halalBeef.ingredientId,
          toUnit: halalBeef.unit,
          fromUnits: new Map(regularBeef.map((i) => [i.ingredientId, i.unit])),
        }
      : null

  const modifier = (recipeId: string): Modifier => {
    const recipe = recipes.get(recipeId)
    if (recipe && /halal/i.test(recipe.name)) return halalSwap ?? { kind: "add" }
    const word = recipe ? removalWord(recipe.name) : null
    if (!recipe || word === null) return { kind: "add" }
    // What it removes: the removal recipe's own lines when it lists any, else
    // the word after Remove/No matched against the item names.
    const listed = recipe.lines.flatMap((l) => (l.canonicalIngredientId ? [l.canonicalIngredientId] : []))
    if (listed.length > 0) return { kind: "remove", ids: new Set(listed) }
    const re = removalWordPattern(word)
    return { kind: "remove", ids: new Set(items.filter((i) => re.test(i.rawName)).map((i) => i.ingredientId)) }
  }

  const reached = new Set<string>()
  const unconverted = new Set<string>()
  // A regular beef whose unit cannot become the halal beef's: its swap is never
  // given as a wrong number, the halal figure is marked unknown.
  if (halalSwap?.kind === "swap") {
    for (const u of halalSwap.fromUnits.values()) if (convertQty(1, u, halalSwap.toUnit) == null) unconverted.add(halalSwap.to)
    // A halal add-on recipe moves beef to halal beef, so a sale reaches it and
    // it has a sold figure (unknown, not a wrong number, when a unit would not convert).
    if ([...recipes.values()].some((r) => /halal/i.test(r.name))) reached.add(halalSwap.to)
  }
  for (const id of recipes.keys()) {
    const f = fullOf(id)
    for (const ing of f.use.keys()) reached.add(ing)
    for (const ing of f.bad) {
      reached.add(ing)
      unconverted.add(ing)
    }
  }

  return { full: (id) => fullOf(id).use, takeOff: (id, ids) => takeOff(id, ids), modifier, reached, unconverted }
}

// ---------------------------------------------------------------------------
// Orders → expected use
// ---------------------------------------------------------------------------

/** Order lines, summed by the adapter per store and stretch of time (`seg`). */
export type SoldItemRow = { storeId: string; seg: number; canceled: boolean; name: string; qty: number }
/** Add-on lines: `uses` is Σ add-on quantity × its item's quantity, before the pack rule. */
export type SoldAddOnRow = {
  storeId: string
  seg: number
  canceled: boolean
  parentName: string
  skuId: string | null
  name: string
  subHeader: string | null
  uses: number
}

type Expected = {
  /** `bucketKey(storeId, seg)` → what that stretch's orders needed. */
  use: Map<string, Use>
  /** Units sold of items with no recipe linked, and add-on uses with none. */
  unlinkedItems: number
  unlinkedAddOns: number
  /** Units on cancelled orders, left out. */
  canceledItems: number
  /**
   * Halal add-ons rung, per store: every add-on with "halal" in its name,
   * linked or not, after the pack rule.
   */
  halalUses: Map<string, number>
}

export const bucketKey = (storeId: string, seg: number) => `${storeId}|${seg}`

export function expectedUse(input: {
  items: ReadonlyArray<SoldItemRow>
  addOns: ReadonlyArray<SoldAddOnRow>
  book: UseBook
  itemRecipe: (storeId: string, name: string) => string | undefined
  addOnRecipe: (storeId: string, skuId: string) => string | undefined
}): Expected {
  const { book } = input
  const out: Expected = { use: new Map(), unlinkedItems: 0, unlinkedAddOns: 0, canceledItems: 0, halalUses: new Map() }
  const bucket = (storeId: string, seg: number): Use => {
    const k = bucketKey(storeId, seg)
    let u = out.use.get(k)
    if (!u) out.use.set(k, (u = new Map()))
    return u
  }

  for (const row of input.items) {
    if (!(row.qty > 0)) continue
    if (row.canceled) {
      out.canceledItems += row.qty
      continue
    }
    const recipeId = input.itemRecipe(row.storeId, row.name)
    if (!recipeId) {
      out.unlinkedItems += row.qty
      continue
    }
    addUse(bucket(row.storeId, row.seg), book.full(recipeId), row.qty)
  }

  for (const row of input.addOns) {
    if (row.canceled) continue
    const uses = row.uses * packToppingMultiplier(row.parentName, row.name, row.subHeader)
    if (!Number.isFinite(uses) || uses <= 0) continue
    if (/halal/i.test(row.name)) out.halalUses.set(row.storeId, (out.halalUses.get(row.storeId) ?? 0) + uses)
    const recipeId = row.skuId ? input.addOnRecipe(row.storeId, row.skuId) : undefined
    if (!recipeId) {
      out.unlinkedAddOns += uses
      continue
    }
    const into = bucket(row.storeId, row.seg)
    const mod = book.modifier(recipeId)
    if (mod.kind === "add") {
      addUse(into, book.full(recipeId), uses)
      continue
    }
    // A removal is read off the item it was rung on. With no recipe for that
    // item there is nothing to take it from: unlinked, not dropped.
    const parent = input.itemRecipe(row.storeId, row.parentName)
    if (!parent) {
      out.unlinkedAddOns += uses
      continue
    }
    if (mod.kind === "remove") {
      addUse(into, book.takeOff(parent, mod.ids), -uses)
      continue
    }
    // A swap moves one slider's regular beef to halal beef. A parent with no
    // beef (a drink) has nothing to swap: unlinked, so it shows.
    const taken = book.takeOff(parent, mod.from)
    if (taken.size === 0) {
      out.unlinkedAddOns += uses
      continue
    }
    let total = 0
    let ok = true
    for (const [id, q] of taken) {
      const c = convertQty(q, mod.fromUnits.get(id) ?? mod.toUnit, mod.toUnit)
      if (c == null) ok = false
      else total += c
    }
    if (!ok) {
      out.unlinkedAddOns += uses
      continue
    }
    addUse(into, taken, -uses)
    into.set(mod.to, (into.get(mod.to) ?? 0) + total * uses)
  }
  return out
}

// ---------------------------------------------------------------------------
// Amounts in kitchen units
// ---------------------------------------------------------------------------

export type Amount = {
  /** In the item's recipe unit. */
  qty: number
  /** In the unit people take inventory in: "12.5 cases". */
  kitchen: string
  /** `qty` × the item's cost. Null when the item has no price. */
  dollars: number | null
}

function fmtKitchen(n: number): string {
  const abs = Math.abs(n)
  const s = abs.toLocaleString("en-US", { maximumFractionDigits: abs < 10 ? 1 : 0 })
  return n < 0 && s !== "0" ? `−${s}` : s
}


/**
 * An amount in the unit it is inventoried in, from the item's layers: the
 * biggest box it fills at least one of, else the smallest box that has a
 * size. Only an item with no sized box falls back to the recipe unit.
 */
/** The box `kitchenQty` says an amount in. Null when the item has no sized box: it is said in its own unit. */
function kitchenLayer(layers: ReadonlyArray<Layer>, sizeBy: number): Layer | undefined {
  const sized = layers.filter((l) => !l.unsized && l.per > 0 && !/^loose \(/i.test(l.label))
  // `sizeBy` picks the box, so every amount on one row can be said in the same one.
  return sized.find((l) => Math.abs(sizeBy) >= l.per) ?? sized[sized.length - 1]
}

/** The box and its size, for a chart drawn in the unit the row is said in. */
export function kitchenBox(layers: ReadonlyArray<Layer>, unit: string, sizeBy: number): { label: string; per: number } {
  const layer = kitchenLayer(layers, sizeBy)
  return layer ? { label: layer.label.toLowerCase(), per: layer.per } : { label: unit, per: 1 }
}

export function kitchenQty(qty: number, layers: ReadonlyArray<Layer>, unit: string, sizeBy: number = qty): string {
  const layer = kitchenLayer(layers, sizeBy)
  if (!layer) {
    const neg = qty < 0
    const s = /^(oz|lb)$/i.test(unit.trim()) ? showQty(Math.abs(qty), unit) : `${fmtQty(Math.abs(qty))} ${unit}`
    return neg ? `−${s}` : s
  }
  const text = fmtKitchen(qty / layer.per)
  const label = layer.label.toLowerCase()
  return `${text} ${text === "1" || text === "−1" ? singular(label) : label}`
}

// ---------------------------------------------------------------------------
// One span, one item, one store (or all of them)
// ---------------------------------------------------------------------------

export type ItemInfo = TrackedItem & {
  /** What the owner calls it. */
  name: string
  /** An uploaded photo is served for it. */
  hasPhoto?: boolean
  cost: number | null
  layers: Layer[]
}

/** What an inventory says about one item's shelf. */
type ShelfRead =
  | { kind: "counted"; qty: number }
  /** A box on the line has no size yet, so the line is not the whole shelf. */
  | { kind: "unsized" }
  /** There was an inventory, and this item was not on it. */
  | { kind: "not_counted" }
  | { kind: "no_count" }

export type BvsState =
  /** Inventoried at both ends: used and gap are known. */
  | "compared"
  /** Bought and sold are known; the shelf change is not. */
  | "needs_inventories"
  | "no_bills"
  /** A bill line for it is in a unit that cannot be converted: bought is not known. */
  | "bill_unit"
  | "no_recipe"
  /** A recipe line for it would not convert: sold is not known. */
  | "recipe_line"

/** What kind of comparison the row is. See the module comment. */
export type BvsKind = "gap" | "four_weeks" | "week" | "unknown"

export type BvsRow = {
  ingredientId: string
  name: string
  rawName: string
  /** An uploaded photo is served for the item. */
  hasPhoto: boolean
  state: BvsState
  kind: BvsKind
  /** Why it is not `compared`, in words. Null when it is. */
  why: string | null
  /** Null when it is not known: no bills on file, or a bill line that would not convert. */
  bought: Amount | null
  /** What the bills in `bought` came to, as invoiced. */
  spend: number
  /** What the orders needed. Null when it is not known. */
  sold: Amount | null
  opening: Amount | null
  closing: Amount | null
  /** One of the two inventories had a box with no size on this item, so it is not its whole shelf. */
  unsized: boolean
  /** opening + bought − closing. */
  used: Amount | null
  /** used − sold. Only on a "gap" row. */
  gap: Amount | null
  /** bought − sold over four weeks or more. Only on a "four_weeks" row; a single week has none. */
  diff: Amount | null
  /** `gap` or `diff`: the one difference the row may be ranked by. Null on "week" and "unknown". */
  basis: Amount | null
  /**
   * On a "four_weeks" row: bought and sold week by week, oldest first, in the
   * row's unit, so a steady excess and a one-off delivery look different.
   * Facts to read, not an explanation: nothing here discounts the difference.
   */
  weekly: { bought: number[]; sold: number[]; said: string } | null
  /** The item's recipe unit, every amount here is in ("oz"); `box.per` is in it too. */
  unit: string
  /** The box the row's amounts are said in ("cases") and how many of the item's unit one holds, so a chart can use the same one. */
  box: { label: string; per: number }
  /** On a company "four_weeks" row: the one store whose own difference is the company's, to within a fifth. */
  mostly: string | null
  /** Rejected bills for this item dated in the span ("Premier Meat Company, 19 Nov"). Not in `bought`. */
  rejectedBills: string[]
  /** `bought` rests on at least one bill not checked yet: a "Rough figure". False when bought is not known. */
  rough: boolean
  /** Of `bought`, what came on invoice lines charged $0: free goods are stock, and are said. Null when none. */
  noCharge: Amount | null
}

type BoughtRead = {
  /** Some bill for this item has reached this store's file lately. */
  onFile: boolean
  qty: number
  spend: number
  /** Bills with a line in a unit that would not convert ("Sysco, 25 Nov"). Any makes bought unknown. */
  unreadable: string[]
  /** Rejected bills for the item dated in the span. Said, never added in. */
  rejected?: string[]
  /** How many of the bills in `qty` are not checked yet. Any makes the figure rough. */
  waiting?: number
  /** Of `qty`, what is on lines charged $0. */
  freeQty?: number
}

const SHELF_WHY: Record<Exclude<ShelfRead["kind"], "counted">, (which: string) => string> = {
  unsized: (which) => `Part of the shelf has no size yet, so ${which} is not the whole shelf.`,
  not_counted: (which) => `Needs two inventories: it was not on ${which}.`,
  no_count: (which) => `Needs two inventories: ${which} is missing.`,
}

/** What was bought, or null when it is not known: no bills on file, or a line that would not convert. */
export function knownBought(b: Pick<BoughtRead, "onFile" | "qty" | "unreadable">): number | null {
  return b.onFile && b.unreadable.length === 0 ? b.qty : null
}

/** What was sold, or null when no recipe gives it. Removals can outrun sales only through a recipe mistake: never below zero. */
export function knownSold(qty: number, recipe: RecipeState): number | null {
  return recipe === "ok" ? Math.max(0, qty) : null
}

/** "ok", or why an item has no sold figure. */
type RecipeState = "ok" | "none" | "unconverted"

export function recipeState(ingredientId: string, hasRecipe: ReadonlySet<string>, unconverted?: ReadonlySet<string>): RecipeState {
  return unconverted?.has(ingredientId) ? "unconverted" : hasRecipe.has(ingredientId) ? "ok" : "none"
}

export function figureRow(input: {
  item: ItemInfo
  /** "ok", or why there is no sold figure. */
  recipe: RecipeState
  bought: BoughtRead
  sold: number
  opening: ShelfRead
  closing: ShelfRead
  /** How many inventory weeks the span covers. */
  weeks: number
  /** Words for a missing inventory, when the default does not fit. */
  inventoriesWhy?: string
  /** Words for missing bills, when "No bills on file." does not say enough. */
  billsWhy?: string
  /** Words for no recipe, when the default does not fit (halal beef). */
  recipeWhy?: string
  /** Bought and sold for each week of the span, oldest first. Kept on a "four_weeks" row only. */
  weekly?: { bought: number[]; sold: number[] }
}): BvsRow {
  const { item } = input
  // One unit for the whole row: the box the bigger of bought and sold fills.
  const sizeBy = Math.max(Math.abs(input.bought.qty), Math.abs(input.sold))
  const amount = (qty: number): Amount => ({
    qty,
    kitchen: kitchenQty(qty, item.layers, item.unit, sizeBy > 0 ? sizeBy : qty),
    dollars: item.cost == null ? null : qty * item.cost,
  })
  const unreadable = input.bought.unreadable
  const boughtQty = knownBought(input.bought)
  const bought = boughtQty === null ? null : amount(boughtQty)
  const soldQty = knownSold(input.sold, input.recipe)
  const sold = soldQty === null ? null : amount(soldQty)
  const opening = input.opening.kind === "counted" ? amount(input.opening.qty) : null
  const closing = input.closing.kind === "counted" ? amount(input.closing.qty) : null
  const used = bought && opening && closing ? amount(opening.qty + bought.qty - closing.qty) : null
  const gap = used && sold ? amount(used.qty - sold.qty) : null
  // One week of bought against sold is a delivery date, not a finding.
  const diff = !gap && bought && sold && input.weeks >= FLOW_WEEKS ? amount(bought.qty - sold.qty) : null

  const unreadableWhy = `A line on the ${listWords(unreadable)} ${unreadable.length === 1 ? "invoice" : "invoices"} can't be read as an amount, so bought is not known.`
  let state: BvsState
  let why: string | null = null
  if (input.recipe === "none") {
    state = "no_recipe"
    why = input.recipeWhy ?? "No recipe uses it yet, so there is nothing sold to compare."
  } else if (input.recipe === "unconverted") {
    state = "recipe_line"
    why = "A recipe has a line for it in a unit we can't convert, so sold is not known."
  } else if (unreadable.length > 0) {
    state = "bill_unit"
    why = unreadableWhy
  } else if (!bought) {
    state = "no_bills"
    why = input.billsWhy ?? "No invoices on file."
  } else if (!gap) {
    state = "needs_inventories"
    why =
      input.inventoriesWhy ??
      (input.opening.kind !== "counted"
        ? SHELF_WHY[input.opening.kind]("the inventory the week before")
        : input.closing.kind !== "counted"
          ? SHELF_WHY[input.closing.kind]("this week's inventory")
          : null)
  } else {
    state = "compared"
  }
  // Two unknowns on one row are both said: no sold figure does not excuse a missing bought.
  if ((state === "no_recipe" || state === "recipe_line") && unreadable.length > 0) why = `${why} ${unreadableWhy}`
  return {
    ingredientId: item.ingredientId,
    name: item.name,
    rawName: item.rawName,
    hasPhoto: item.hasPhoto ?? false,
    state,
    kind: gap ? "gap" : diff ? "four_weeks" : bought && sold ? "week" : "unknown",
    why,
    bought,
    spend: input.bought.spend,
    sold,
    opening,
    closing,
    unsized: input.opening.kind === "unsized" || input.closing.kind === "unsized",
    used,
    gap,
    diff,
    basis: gap ?? diff,
    weekly: diff && !gap && input.weekly ? { ...input.weekly, said: weeklySaid(input.weekly, amount) } : null,
    unit: item.unit,
    box: kitchenBox(item.layers, item.unit, sizeBy > 0 ? sizeBy : 1),
    mostly: null,
    rejectedBills: input.bought.rejected ?? [],
    rough: bought !== null && (input.bought.waiting ?? 0) > 0,
    noCharge: bought && (input.bought.freeQty ?? 0) > 0 ? amount(input.bought.freeQty!) : null,
  }
}

/** "Bought 25, 22, 23, 15 cases · sold 11, 12, 10, 11": the unit once, on the first list. */
function weeklySaid(w: { bought: number[]; sold: number[] }, amount: (qty: number) => Amount): string {
  const split = (qty: number) => {
    const k = amount(qty).kitchen
    const at = k.indexOf(" ")
    return at < 0 ? { n: k, unit: "" } : { n: k.slice(0, at), unit: k.slice(at + 1) }
  }
  const bought = w.bought.map(split)
  // "1 case" among "cases": say the plural the others use.
  const unit = bought.map((b) => b.unit).sort((a, b) => b.length - a.length)[0] ?? ""
  return `Bought ${bought.map((b) => b.n).join(", ")}${unit ? ` ${unit}` : ""} · sold ${w.sold.map((q) => split(q).n).join(", ")}`
}

/**
 * Weeks of a row's four with sales and nothing on any invoice. The app cannot
 * tell an invoice that never reached it from a week with no delivery, so such
 * a week is never read as "used more than came in". The item sheet's store
 * lines and the lists both count them here.
 */
export function noInvoiceWeeks(weekly: { bought: number[]; sold: number[] } | null | undefined): number {
  return weekly ? weekly.bought.filter((q, i) => q === 0 && weekly.sold[i] > 0).length : 0
}

/** From this many weeks without an invoice, a row's dollar figure is mostly missing invoices: it is marked, not given. */
export const INVOICES_MISSING_WEEKS = 2

/**
 * The rows of a list whose figure is not given because invoices are missing
 * for `INVOICES_MISSING_WEEKS` or more of the weeks: on a store's list, that
 * store's own weeks; on the all-stores list, any store's, since the company's
 * figure has that store's gap in it.
 */
export function invoicesMissing(scope: Pick<BvsScope, "id" | "rows">, stores: ReadonlyArray<Pick<BvsScope, "rows">>): Set<string> {
  const rowsOf = scope.id === ALL_STORES_SCOPE ? stores : [scope]
  const out = new Set<string>()
  for (const s of rowsOf) for (const r of s.rows) if (noInvoiceWeeks(r.weekly) >= INVOICES_MISSING_WEEKS) out.add(r.ingredientId)
  return out
}

export type BvsTotals = {
  items: number
  /** Rows with a difference (`basis`): "gap" and "four_weeks" rows. */
  checked: number
  /** Of those, rows inventoried at both ends. */
  compared: number
  /** Rows with bought and sold for one week and, on purpose, no difference. */
  weekOnly: number
  noBills: number
  noRecipe: number
  /** Bought or sold not known for any other reason (a bill or recipe line that would not convert). */
  unreadable: number
  /** Checked rows with no price: in the list, not in the dollars. */
  unpriced: number
  /** Rows with a difference whose bought rests on a bill not checked yet. */
  rough: number
  /** Over the checked, priced rows only, so the three add up. Null when there are none. */
  boughtDollars: number | null
  soldDollars: number | null
  basisDollars: number | null
  /**
   * Rows with a difference that the list marks "invoices missing"
   * (`invoicesMissing`): no figure is given for them, so they are not
   * checked and not in the dollars.
   */
  invoicesMissing: number
}

/** `missing`: the rows `invoicesMissing` marks, left out of the checked rows and the dollars. */
export function totalsOf(rows: ReadonlyArray<BvsRow>, missing: ReadonlySet<string> = new Set()): BvsTotals {
  // Only the marked rows that had a difference: one with no invoice at all is already out, and said as that.
  const marked = rows.filter((r) => r.basis && missing.has(r.ingredientId))
  const checked = rows.filter((r) => r.basis && !missing.has(r.ingredientId))
  const priced = checked.filter((r) => r.basis!.dollars != null)
  const sum = (f: (r: BvsRow) => number) => (priced.length ? priced.reduce((t, r) => t + f(r), 0) : null)
  return {
    items: rows.length,
    checked: checked.length,
    compared: checked.filter((r) => r.kind === "gap").length,
    weekOnly: rows.filter((r) => r.kind === "week").length,
    noBills: rows.filter((r) => r.state === "no_bills").length,
    noRecipe: rows.filter((r) => r.state === "no_recipe").length,
    unreadable: rows.filter((r) => r.state === "bill_unit" || r.state === "recipe_line").length,
    unpriced: checked.length - priced.length,
    rough: checked.filter((r) => r.rough).length,
    // "Bought" beside an inventoried shelf is what left the shelf, so it is `used` there.
    boughtDollars: sum((r) => (r.used ?? r.bought!).dollars ?? 0),
    soldDollars: sum((r) => r.sold!.dollars ?? 0),
    basisDollars: sum((r) => r.basis!.dollars ?? 0),
    invoicesMissing: marked.length,
  }
}

/**
 * Rows that have a difference, biggest dollars first, either way; then the
 * rest by what sold, which says nothing about a gap. Nothing is flagged.
 */
export function rankRows(rows: ReadonlyArray<BvsRow>): BvsRow[] {
  const size = (r: BvsRow) => (r.basis ? Math.abs(r.basis.dollars ?? 0) : -1)
  return [...rows].sort(
    (a, b) =>
      Number(Boolean(b.basis)) - Number(Boolean(a.basis)) ||
      size(b) - size(a) ||
      (b.sold?.dollars ?? 0) - (a.sold?.dollars ?? 0) ||
      b.spend - a.spend ||
      a.name.localeCompare(b.name),
  )
}

// ---------------------------------------------------------------------------
// A span for every store, and the company
// ---------------------------------------------------------------------------

export type CountMark = {
  id: string
  storeId: string
  /** `countedAt`: which week the count is in. */
  at: Date
  /**
   * Where its stretch of orders and bills is cut (`flowMarks` in
   * `count-week.ts`): when it was really done for a count carrying a filing
   * stamp, else `at`. Left out, `at`.
   */
  flowAt?: Date
  by: string | null
  /** Ingredient id → the line. `whole` is false when a box on it has no size. */
  lines: ReadonlyMap<string, { qty: number; whole: boolean }>
}

/** A matched invoice line, already in the item's recipe unit (`qty` null when it would not convert). */
export type BillLine = {
  invoiceId: string
  storeId: string | null
  ingredientId: string
  /** The invoice date, YYYY-MM-DD. */
  day: string
  qty: number | null
  spend: number
  /**
   * "counted": matched or approved, in bought. "waiting": not yet checked, in
   * bought too, and any figure resting on one is rough (owner, 2026-12-09).
   * "rejected": the owner said it is wrong (often a duplicate): left out of
   * bought and said apart.
   */
  status: "counted" | "waiting" | "rejected"
  /** How the bill is named in a sentence: "Sysco, 25 Nov". */
  label: string
  /** A line with a quantity and a $0 total: counted as bought, and said. */
  free?: boolean
}

export type CountRef = { id: string; at: string; by: string | null }

export type BvsScope = {
  /** A store id, or "all". */
  id: string
  name: string
  /** "count": from the inventory before the span to the one that ends it. "week": Monday to Monday. */
  cut: "count" | "week"
  from: string
  to: string
  rows: BvsRow[]
  totals: BvsTotals
  opening: CountRef | null
  closing: CountRef | null
  /**
   * Bills in the span left out of bought: the rejected ones. Only bills with a
   * line for an item on the inventory list are counted, and `spend` is only
   * those lines: a rejected invoice for napkins is not here, and a rejected
   * $2,000 invoice with $300 of beef on it is here as $300.
   */
  leftOut: { rejected: { bills: number; spend: number } }
  /** Bills in the span not checked yet, counted the same way. They are in bought, so the figures on them are rough. */
  unchecked: { bills: number; spend: number }
}

const ALL = ALL_STORES_SCOPE
/** One store "carries most of" a company difference at this share of it or more. */
const MOSTLY_SHARE = 0.8

/** The business day an inventory belongs to: one finished at 1 am was the day before's. */
export function countDay(at: Date): string {
  return businessDay(new Date(at.getTime() - TURNOVER_MS))
}

function shelfOf(count: CountMark | null, ingredientId: string): ShelfRead {
  if (!count) return { kind: "no_count" }
  const line = count.lines.get(ingredientId)
  if (!line) return { kind: "not_counted" }
  return line.whole ? { kind: "counted", qty: line.qty } : { kind: "unsized" }
}

const refOf = (c: CountMark | null): CountRef | null => (c ? { id: c.id, at: c.at.toISOString(), by: c.by } : null)

/** The store's last finished inventory inside [from, to). */
function countIn(counts: ReadonlyArray<CountMark>, storeId: string, from: Date, to: Date): CountMark | null {
  let best: CountMark | null = null
  for (const c of counts) {
    if (c.storeId !== storeId || c.at < from || c.at >= to) continue
    if (!best || c.at > best.at) best = c
  }
  return best
}

type BoughtPart = Omit<BoughtRead, "onFile" | "rejected" | "freeQty"> & { freeQty: number; rejected: string[]; waitingBills: Map<string, number>; rejectedBills: Map<string, number> }

/**
 * One store's bills for one item on the days `inDay` lets in (`storeId` null:
 * bills with no store on them). Checked and waiting bills are bought (owner,
 * 2026-12-09): a waiting one is also kept by invoice in `waitingBills`, so the
 * figure can be called rough and the bills counted. Rejected ones are kept
 * apart by invoice so they can be said, and a line whose amount could not be
 * read is named, never counted as nothing.
 */
export function boughtIn(bills: ReadonlyArray<BillLine>, storeId: string | null, ingredientId: string, inDay: (day: string) => boolean): BoughtPart {
  const out: BoughtPart = { qty: 0, spend: 0, unreadable: [], freeQty: 0, rejected: [], waitingBills: new Map(), rejectedBills: new Map() }
  for (const b of bills) {
    if (b.storeId !== storeId || b.ingredientId !== ingredientId || !inDay(b.day)) continue
    if (b.status === "rejected") {
      out.rejectedBills.set(b.invoiceId, (out.rejectedBills.get(b.invoiceId) ?? 0) + b.spend)
      if (!out.rejected.includes(b.label)) out.rejected.push(b.label)
      continue
    }
    if (b.status === "waiting") out.waitingBills.set(b.invoiceId, (out.waitingBills.get(b.invoiceId) ?? 0) + b.spend)
    out.spend += b.spend
    if (b.qty == null) {
      if (!out.unreadable.includes(b.label)) out.unreadable.push(b.label)
    } else {
      out.qty += b.qty
      if (b.free) out.freeQty += b.qty
    }
  }
  return out
}

/** How far before a span a bill still says that bills for the item reach us. */
const BILLS_ON_FILE_DAYS = 56

/**
 * `${storeId}|${ingredientId}` for each store with a bill for the item dated
 * from `BILLS_ON_FILE_DAYS` before `from` up to `toDay`. Rarer than that and
 * "bought nothing" cannot be told from "the bills never reach us". A rejected
 * bill says nothing reached us: an item with only rejected bills has none.
 */
export function billsOnFile(bills: ReadonlyArray<BillLine>, from: Date, toDay: string): Set<string> {
  const fileFrom = businessDay(new Date(from.getTime() - BILLS_ON_FILE_DAYS * 86_400_000))
  const onFile = new Set<string>()
  for (const b of bills) if (b.status !== "rejected" && b.day >= fileFrom && b.day <= toDay) onFile.add(`${b.storeId ?? ""}|${b.ingredientId}`)
  return onFile
}

/** The bill days between two inventories: after the first one's day, up to and including the second's. */
export function daysBetweenCounts(opening: Date, closing: Date): (day: string) => boolean {
  const lo = countDay(opening)
  const hi = countDay(closing)
  return (day) => day > lo && day <= hi
}

/**
 * One span of inventory weeks (`from` Monday 4 am to `to` Monday 4 am), for
 * each store and for the company.
 *
 * A store with a finished inventory in the span's last week and one in the
 * week before the span is cut at those two: orders between the two instants,
 * and bills dated after the first one's day up to the second's (a delivery
 * lands in the morning, an inventory is taken at night). A store without both
 * is Monday to Monday, has no "used", and gets a difference only over four
 * weeks or more (`BvsRow.kind`).
 *
 * The company adds the stores, so a case one store handed another is in both
 * its "bought" and its shelves and cancels out. It is cut at the inventories
 * only when every store is; otherwise it is Monday to Monday for all of them.
 */
export function buildSpan(input: {
  items: ReadonlyArray<ItemInfo>
  stores: ReadonlyArray<{ id: string; name: string }>
  from: Date
  to: Date
  /** The Monday 4 am before `from`. */
  before: Date
  /** Where the span's last week begins. Left out for a single week, where it is `from`. */
  last?: Date
  /** How many inventory weeks the span covers. 1 when left out. */
  weeks?: number
  /** Each week's Monday 4 am and the one after the last (`weeks` + 1 instants), for the week-by-week figures. */
  weekStarts?: ReadonlyArray<Date>
  now: Date
  counts: ReadonlyArray<CountMark>
  bills: ReadonlyArray<BillLine>
  /** Tracked ingredients some recipe reaches, and those with a recipe line that would not convert. */
  hasRecipe: ReadonlySet<string>
  unconverted?: ReadonlySet<string>
  /** Why an item has no recipe, where the default words do not fit. */
  recipeWhy?: ReadonlyMap<string, string>
  /** What a store's orders needed between two instants. */
  use: (storeId: string, from: Date, to: Date) => Use
}): { company: BvsScope; stores: BvsScope[] } {
  const { items, from, to, now } = input
  const weeks = input.weeks ?? 1
  const end = to > now ? now : to
  const fromDay = businessDay(from)
  const toDay = businessDay(to)
  const recipeOf = (id: string) => recipeState(id, input.hasRecipe, input.unconverted)

  type Cut = { opening: CountMark | null; closing: CountMark | null; cut: boolean }
  const cuts = new Map<string, Cut>()
  for (const s of input.stores) {
    const opening = countIn(input.counts, s.id, input.before, from)
    const closing = countIn(input.counts, s.id, input.last ?? from, to)
    cuts.set(s.id, { opening, closing, cut: Boolean(opening && closing) })
  }

  const billsIn = (storeId: string | null, ingredientId: string, inDay: (day: string) => boolean): BoughtPart =>
    boughtIn(input.bills, storeId, ingredientId, inDay)
  const weekDays = (day: string) => day >= fromDay && day < toDay

  // Week by week, Monday to Monday, for the rows that are four weeks of bought against sold.
  const marks = weeks >= FLOW_WEEKS && input.weekStarts && input.weekStarts.length === weeks + 1 ? input.weekStarts : null
  const weekUse = new Map<string, Use[]>()
  const weeklyOf = (storeIds: ReadonlyArray<string | null>, ingredientId: string): { bought: number[]; sold: number[] } | undefined => {
    if (!marks) return undefined
    const bought: number[] = []
    const sold: number[] = []
    for (let k = 0; k + 1 < marks.length; k++) {
      const lo = businessDay(marks[k])
      const hi = businessDay(marks[k + 1])
      let b = 0
      let u = 0
      for (const sid of storeIds) {
        b += billsIn(sid, ingredientId, (day) => day >= lo && day < hi).qty
        if (sid === null) continue
        let uses = weekUse.get(sid)
        if (!uses) weekUse.set(sid, (uses = marks.slice(0, -1).map((a, i) => input.use(sid, a, marks[i + 1] > now ? now : marks[i + 1]))))
        u += Math.max(0, uses[k].get(ingredientId) ?? 0)
      }
      bought.push(b)
      sold.push(u)
    }
    return { bought, sold }
  }

  // A store "has bills on file" for an item when one is dated in the span or
  // the eight weeks before it.
  const onFile = billsOnFile(input.bills, from, toDay)

  /** One store's figures, cut at its inventories or Monday to Monday. */
  const storeParts = (storeId: string, byCount: boolean) => {
    const c = cuts.get(storeId)!
    const cut = byCount && c.cut
    const a = cut ? (c.opening!.flowAt ?? c.opening!.at) : from
    const b = cut ? (c.closing!.flowAt ?? c.closing!.at) : end
    const inDay = cut ? daysBetweenCounts(a, b) : weekDays
    return { c, cut, a, b, use: input.use(storeId, a, b), inDay }
  }
  const tally = () => {
    const seen = { waiting: new Map<string, number>(), rejected: new Map<string, number>() }
    const put = (into: Map<string, number>, m: Map<string, number>) => {
      for (const [id, spend] of m) into.set(id, (into.get(id) ?? 0) + spend)
    }
    const sum = (m: Map<string, number>) => ({ bills: m.size, spend: [...m.values()].reduce((t, n) => t + n, 0) })
    return {
      add: (b: BoughtPart) => {
        put(seen.waiting, b.waitingBills)
        put(seen.rejected, b.rejectedBills)
      },
      done: () => ({ leftOut: { rejected: sum(seen.rejected) }, unchecked: sum(seen.waiting) }),
    }
  }

  const built: BvsScope[] = input.stores.map((s) => {
    const p = storeParts(s.id, true)
    const leftOut = tally()
    const rows = items.map((item) => {
      const b = billsIn(s.id, item.ingredientId, p.inDay)
      leftOut.add(b)
      return figureRow({
        item,
        recipe: recipeOf(item.ingredientId),
        recipeWhy: input.recipeWhy?.get(item.ingredientId),
        bought: { onFile: onFile.has(`${s.id}|${item.ingredientId}`), qty: b.qty, spend: b.spend, unreadable: b.unreadable, rejected: b.rejected, freeQty: b.freeQty, waiting: b.waitingBills.size },
        weekly: p.cut ? undefined : weeklyOf([s.id], item.ingredientId),
        sold: p.use.get(item.ingredientId) ?? 0,
        opening: shelfOf(p.c.opening, item.ingredientId),
        closing: shelfOf(p.c.closing, item.ingredientId),
        weeks,
      })
    })
    return {
      id: s.id,
      name: s.name,
      cut: p.cut ? "count" : "week",
      from: p.a.toISOString(),
      to: p.b.toISOString(),
      rows: rankRows(rows),
      totals: totalsOf(rows),
      opening: refOf(p.c.opening),
      closing: refOf(p.c.closing),
      ...leftOut.done(),
    }
  })
  // A row the list marks "invoices missing" is in no total, by the list's own rule, so the headline and the list agree.
  const stores: BvsScope[] = built.map((s) => ({ ...s, totals: totalsOf(s.rows, invoicesMissing(s, built)) }))

  const allCut = input.stores.length > 0 && input.stores.every((s) => cuts.get(s.id)!.cut)
  const parts = input.stores.map((s) => ({ id: s.id, name: s.name, ...storeParts(s.id, allCut) }))
  const counted = input.stores.filter((s) => cuts.get(s.id)!.cut).length
  const companyLeftOut = tally()
  const companyRows = items.map((item) => {
    const id = item.ingredientId
    const rejected: string[] = []
    const bought: BoughtRead = { onFile: false, qty: 0, spend: 0, unreadable: [], rejected, freeQty: 0, waiting: 0 }
    let sold = 0
    // On the company's row an unreadable line names its store ("the Van Nuys
    // KEVIDKO, 9 Nov invoice"), so the sheet's head and the store rows under it
    // agree on where it is: Hollywood's "no invoice on file" is Hollywood's own.
    const add = (b: BoughtPart, store: string | null) => {
      bought.qty += b.qty
      bought.freeQty = (bought.freeQty ?? 0) + b.freeQty
      bought.spend += b.spend
      bought.waiting = (bought.waiting ?? 0) + b.waitingBills.size
      for (const raw of b.unreadable) {
        const label = store ? `${store} ${raw}` : raw
        if (!bought.unreadable.includes(label)) bought.unreadable.push(label)
      }
      for (const label of b.rejected) if (!rejected.includes(label)) rejected.push(label)
      companyLeftOut.add(b)
    }
    const without: string[] = []
    for (const p of parts) {
      if (!onFile.has(`${p.id}|${id}`)) without.push(p.name)
      add(billsIn(p.id, id, p.inDay), input.stores.length > 1 ? p.name : null)
      sold += p.use.get(id) ?? 0
    }
    // A bill with no store on it is still the company's.
    add(billsIn(null, id, weekDays), null)
    // Bought is the company's only when every store's bills are in it.
    bought.onFile = without.length === 0
    const billsWhy =
      without.length === 0
        ? undefined
        : without.length === parts.length
          ? "No invoices on file at any store."
          : `No invoices on file for ${listWords(without)}, so what the company bought is not complete.`
    const shelves = (which: "opening" | "closing"): ShelfRead => {
      const reads = parts.map((p) => shelfOf(p.c[which], id))
      const bad = reads.find((r) => r.kind !== "counted")
      if (bad) return bad
      return { kind: "counted", qty: reads.reduce((t, r) => t + (r.kind === "counted" ? r.qty : 0), 0) }
    }
    const row = figureRow({
      item,
      recipe: recipeOf(id),
      recipeWhy: input.recipeWhy?.get(id),
      bought,
      sold,
      weekly: allCut ? undefined : weeklyOf([...input.stores.map((s) => s.id), null], id),
      opening: allCut ? shelves("opening") : { kind: "no_count" },
      closing: allCut ? shelves("closing") : { kind: "no_count" },
      weeks,
      billsWhy,
      inventoriesWhy: allCut
        ? undefined
        : `Needs two inventories at every store: ${counted} of ${input.stores.length} ${input.stores.length === 1 ? "has" : "have"} both.`,
    })
    // Which store the difference sits in, when one carries four fifths of it or more. A share, not a reason.
    if (row.kind === "four_weeks" && row.diff && row.diff.qty !== 0 && input.stores.length > 1) {
      const total = row.diff.qty
      const top = stores
        .map((s) => ({ name: s.name, diff: s.rows.find((r) => r.ingredientId === id)?.diff?.qty ?? 0 }))
        .filter((s) => s.diff !== 0 && s.diff > 0 === total > 0)
        .sort((a, b) => Math.abs(b.diff) - Math.abs(a.diff))[0]
      // Not when the other stores pull hard the other way: then no one store "is" the company's difference.
      const share = top ? Math.abs(top.diff) / Math.abs(total) : 0
      if (top && share >= MOSTLY_SHARE && share <= 1 / MOSTLY_SHARE) row.mostly = top.name
    }
    return row
  })

  return {
    company: {
      id: ALL,
      name: "All stores",
      cut: allCut ? "count" : "week",
      from: from.toISOString(),
      to: end.toISOString(),
      rows: rankRows(companyRows),
      totals: totalsOf(companyRows, invoicesMissing({ id: ALL, rows: companyRows }, stores)),
      opening: null,
      closing: null,
      ...companyLeftOut.done(),
    },
    stores,
  }
}
