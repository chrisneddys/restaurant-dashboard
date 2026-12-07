import { fmtQty, showQty, type Layer } from "@/lib/counter/count-layers"
import { businessDay } from "@/lib/counter/business-date"
import { convertQty } from "@/lib/inventory/usage-math"
import { packToppingMultiplier } from "@/lib/pack-toppings"
import { removalWord, removalWordPattern } from "@/lib/removal-words"

/**
 * Bought versus sold: the one module that owns the question "does what we
 * bought match what the stores sold?" for a count week.
 *
 * Per item on the count list:
 *
 *   used  = opening count + bought − closing count
 *   gap   = used − sold
 *
 * `bought` is invoice lines matched to the ingredient. `sold` is what the
 * orders needed by the recipes: every order line and every add-on on every
 * channel, read from the orders themselves. The older inventory engine
 * (`inventory/store-inventory-context.ts`) reads daily item totals by name,
 * which carry no add-ons, so it never saw a topping, an extra patty, a
 * "Remove Cheese" or a cancelled order. This module does not use it.
 *
 * The rules, all settled by the owner:
 *  - an add-on's use is its own recipe, once per line × the item's quantity;
 *  - on a delivery pack a topping counts once per slider (`pack-toppings.ts`);
 *  - "Remove …" / "No …" takes one slider's worth of that ingredient off;
 *  - "Make it Halal" moves one slider's beef to halal beef;
 *  - a cancelled order uses no food.
 *
 * What is not known is said, never filled in: no count at both ends means no
 * "used" and no "gap"; no bills on file means no "bought". Staff meals, comps
 * and remakes are not recorded anywhere, so they sit inside the gap.
 *
 * Everything here is arithmetic on rows the adapter loaded
 * (`adapters/bought-vs-sold.ts`); nothing in this file reads the database.
 */

/** Otter's status for an order that was cancelled. */
export const CANCELED_STATUS = "OFO_STATUS_CANCELED"

/** The count week turns over at 4:00 am, so a count after close belongs to the day before. */
const TURNOVER_MS = 4 * 60 * 60 * 1000

/** One sentence, shown wherever a gap is: what the gap still holds. */
export const UNTRACKED_NOTE =
  "Staff meals, free food and remakes are not recorded yet, so they are inside the gap."

// ---------------------------------------------------------------------------
// Recipes → what one sale uses
// ---------------------------------------------------------------------------

export type RecipeLine = {
  quantity: number
  unit: string
  canonicalIngredientId: string | null
  componentRecipeId: string | null
}
export type RecipeBook = Map<string, { name: string; lines: RecipeLine[] }>

/** An item on the count list. `unit` is the recipe unit every amount is kept in. */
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
  /** Moves the item's `from` ingredients to `to`. */
  | { kind: "swap"; from: ReadonlySet<string>; to: string }

export type UseBook = {
  /** Everything one serving of the recipe uses, sub-recipes included. */
  full: (recipeId: string) => Use
  /** One slider's worth of `ids` on this recipe: what a removal takes off. */
  takeOff: (recipeId: string, ids: ReadonlySet<string>) => Use
  modifier: (recipeId: string) => Modifier
  /** Tracked ingredients some recipe (or the halal swap) reaches. */
  reached: ReadonlySet<string>
}

const HALAL_SWAP = /^\s*mod:\s*make\s+(?:it\s+|them\s+)?halal\b/i

export function buildUseBook(recipes: RecipeBook, items: ReadonlyArray<TrackedItem>): UseBook {
  const unitOf = new Map(items.map((i) => [i.ingredientId, i.unit]))
  const direct = new Map<string, Use>()
  const full = new Map<string, Use>()

  const directOf = (recipeId: string): Use => {
    let u = direct.get(recipeId)
    if (u) return u
    u = new Map()
    for (const l of recipes.get(recipeId)?.lines ?? []) {
      const unit = l.canonicalIngredientId ? unitOf.get(l.canonicalIngredientId) : undefined
      if (!l.canonicalIngredientId || unit === undefined) continue
      const q = convertQty(l.quantity, l.unit, unit)
      if (q != null) u.set(l.canonicalIngredientId, (u.get(l.canonicalIngredientId) ?? 0) + q)
    }
    direct.set(recipeId, u)
    return u
  }

  const fullOf = (recipeId: string, stack: string[] = []): Use => {
    const done = full.get(recipeId)
    if (done) return done
    const u: Use = new Map()
    // A recipe that contains itself uses nothing through that loop.
    if (stack.includes(recipeId)) return u
    addUse(u, directOf(recipeId))
    for (const l of recipes.get(recipeId)?.lines ?? []) {
      if (l.componentRecipeId) addUse(u, fullOf(l.componentRecipeId, [...stack, recipeId]), l.quantity)
    }
    if (stack.length === 0) full.set(recipeId, u)
    return u
  }

  /**
   * The recipe's own matching lines when it has them (a Double Slider's two
   * slices). When it has none, the first sub-recipe that does, counted once:
   * a combo rings "Remove Cheese" once per slider, so one use is one slider's
   * cheese. The same walk food cost prices (`removalCreditPerUse`).
   */
  const takeOff = (recipeId: string, ids: ReadonlySet<string>, depth = 0): Use => {
    const own: Use = new Map()
    for (const [id, q] of directOf(recipeId)) if (ids.has(id) && q > 0) own.set(id, q)
    if (own.size > 0 || depth >= 3) return own
    for (const l of recipes.get(recipeId)?.lines ?? []) {
      if (!l.componentRecipeId) continue
      const sub = takeOff(l.componentRecipeId, ids, depth + 1)
      if (sub.size > 0) return sub
    }
    return own
  }

  const beef = items.filter((i) => /\bbeef\b/i.test(i.rawName))
  const halal = beef.find((i) => /halal/i.test(i.rawName))
  const regular = new Set(beef.filter((i) => !/halal/i.test(i.rawName)).map((i) => i.ingredientId))

  const modifier = (recipeId: string): Modifier => {
    const recipe = recipes.get(recipeId)
    if (!recipe) return { kind: "add" }
    if (HALAL_SWAP.test(recipe.name) && halal && regular.size > 0) {
      return { kind: "swap", from: regular, to: halal.ingredientId }
    }
    const word = removalWord(recipe.name)
    if (word === null) return { kind: "add" }
    // What it removes: the removal recipe's own lines when it lists any, else
    // the word after Remove/No matched against the item names.
    const listed = recipe.lines.flatMap((l) => (l.canonicalIngredientId ? [l.canonicalIngredientId] : []))
    if (listed.length > 0) return { kind: "remove", ids: new Set(listed) }
    const re = removalWordPattern(word)
    return { kind: "remove", ids: new Set(items.filter((i) => re.test(i.rawName)).map((i) => i.ingredientId)) }
  }

  const reached = new Set<string>()
  for (const id of recipes.keys()) for (const ing of fullOf(id).keys()) reached.add(ing)
  if (halal && regular.size > 0 && [...recipes.values()].some((r) => HALAL_SWAP.test(r.name))) {
    reached.add(halal.ingredientId)
  }

  return { full: (id) => fullOf(id), takeOff: (id, ids) => takeOff(id, ids), modifier, reached }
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

export type Expected = {
  /** `bucketKey(storeId, seg)` → what that stretch's orders needed. */
  use: Map<string, Use>
  /** Units sold of items with no recipe linked, and add-on uses with none. */
  unlinkedItems: number
  unlinkedAddOns: number
  /** Units on cancelled orders, left out. */
  canceledItems: number
}

export const bucketKey = (storeId: string, seg: number) => `${storeId}|${seg}`

export function expectedUse(input: {
  items: ReadonlyArray<SoldItemRow>
  addOns: ReadonlyArray<SoldAddOnRow>
  book: UseBook
  units: ReadonlyMap<string, string>
  itemRecipe: (storeId: string, name: string) => string | undefined
  addOnRecipe: (storeId: string, skuId: string) => string | undefined
}): Expected {
  const { book } = input
  const out: Expected = { use: new Map(), unlinkedItems: 0, unlinkedAddOns: 0, canceledItems: 0 }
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
    // A removal or a swap is read off the item it was rung on.
    const parent = input.itemRecipe(row.storeId, row.parentName)
    if (!parent) continue
    if (mod.kind === "remove") {
      addUse(into, book.takeOff(parent, mod.ids), -uses)
      continue
    }
    const toUnit = input.units.get(mod.to)
    for (const [id, q] of book.takeOff(parent, mod.from)) {
      const moved = toUnit === undefined ? null : convertQty(q, input.units.get(id) ?? "", toUnit)
      if (moved == null) continue
      into.set(id, (into.get(id) ?? 0) - q * uses)
      into.set(mod.to, (into.get(mod.to) ?? 0) + moved * uses)
    }
  }
  return out
}

// ---------------------------------------------------------------------------
// Amounts in kitchen units
// ---------------------------------------------------------------------------

export type Amount = {
  /** In the item's recipe unit. */
  qty: number
  /** In the unit people count in: "12.5 cases". */
  kitchen: string
  /** `qty` × the item's cost. Null when the item has no price. */
  dollars: number | null
}

function fmtKitchen(n: number): string {
  const abs = Math.abs(n)
  const s = abs.toLocaleString("en-US", { maximumFractionDigits: abs < 10 ? 1 : 0 })
  return n < 0 && s !== "0" ? `−${s}` : s
}

function singular(label: string): string {
  const [first, ...rest] = label.split(" ")
  const one = /(?:x|ch|sh)es$/i.test(first) ? first.slice(0, -2) : /s$/i.test(first) ? first.slice(0, -1) : first
  return [one, ...rest].join(" ")
}

/**
 * An amount in the unit it is counted in, from the item's count layers: the
 * biggest box it fills at least one of, else the smallest box that has a
 * size. Only an item with no sized box falls back to the recipe unit.
 */
export function kitchenQty(qty: number, layers: ReadonlyArray<Layer>, unit: string): string {
  const sized = layers.filter((l) => !l.unsized && l.per > 0 && !/^loose \(/i.test(l.label))
  const layer = sized.find((l) => Math.abs(qty) >= l.per) ?? sized[sized.length - 1]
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
// One week, one item, one store (or all of them)
// ---------------------------------------------------------------------------

export type ItemInfo = TrackedItem & {
  /** What the owner calls it. */
  name: string
  cost: number | null
  layers: Layer[]
}

/** What a count says about one item's shelf. */
export type ShelfRead =
  | { kind: "counted"; qty: number }
  /** A box on the line has no size yet, so the line is not the whole shelf. */
  | { kind: "unsized" }
  /** There was a count, and this item was not on it. */
  | { kind: "not_counted" }
  | { kind: "no_count" }

export type BvsState =
  /** Counted at both ends: used and gap are known. */
  | "compared"
  /** Bought and sold are known; the shelf change is not. */
  | "needs_counts"
  | "no_bills"
  | "no_recipe"

export type BvsRow = {
  ingredientId: string
  name: string
  rawName: string
  state: BvsState
  /** Why it is not `compared`, in words. Null when it is. */
  why: string | null
  /** Null when there are no bills on file. */
  bought: Amount | null
  /** What the bills came to, as invoiced. */
  spend: number
  /** Bill lines in a unit that could not be turned into this item's unit; not in `bought`. */
  skippedLines: number
  /** What the orders needed. Null when no recipe uses the item. */
  sold: Amount | null
  opening: Amount | null
  closing: Amount | null
  /** One of the two counts had a box with no size on this item, so that count is not its whole shelf. */
  unsized: boolean
  /** opening + bought − closing. */
  used: Amount | null
  /** used − sold. */
  gap: Amount | null
  /** bought − sold, with no shelf change. */
  diff: Amount | null
  /** `gap` when there is one, else `diff`: what the list is ranked by. */
  basis: Amount | null
}

export type BoughtRead = {
  /** Some bill for this item has ever reached this store's file. */
  onFile: boolean
  qty: number
  spend: number
  skippedLines: number
}

const SHELF_WHY: Record<Exclude<ShelfRead["kind"], "counted">, (which: string) => string> = {
  unsized: (which) => `Part of the shelf has no size yet, so ${which} is not the whole shelf.`,
  not_counted: (which) => `Needs two counts: it was not on ${which}.`,
  no_count: (which) => `Needs two counts: ${which} is missing.`,
}


export function figureRow(input: {
  item: ItemInfo
  hasRecipe: boolean
  bought: BoughtRead
  sold: number
  opening: ShelfRead
  closing: ShelfRead
  /** Words for a missing count, when the default ("count the week before") does not fit. */
  countsWhy?: string
  /** Words for missing bills, when "No bills on file." does not say enough. */
  billsWhy?: string
}): BvsRow {
  const { item } = input
  const amount = (qty: number): Amount => ({
    qty,
    kitchen: kitchenQty(qty, item.layers, item.unit),
    dollars: item.cost == null ? null : qty * item.cost,
  })
  const bought = input.bought.onFile ? amount(input.bought.qty) : null
  // Removals can outrun what was sold only through a recipe mistake: never below zero.
  const sold = input.hasRecipe ? amount(Math.max(0, input.sold)) : null
  const opening = input.opening.kind === "counted" ? amount(input.opening.qty) : null
  const closing = input.closing.kind === "counted" ? amount(input.closing.qty) : null
  const used = bought && opening && closing ? amount(opening.qty + bought.qty - closing.qty) : null
  const gap = used && sold ? amount(used.qty - sold.qty) : null
  const diff = bought && sold ? amount(bought.qty - sold.qty) : null

  let state: BvsState
  let why: string | null = null
  if (!sold) {
    state = "no_recipe"
    why = "No recipe uses it yet, so there is nothing sold to compare."
  } else if (!bought) {
    state = "no_bills"
    why = input.billsWhy ?? "No bills on file."
  } else if (!gap) {
    state = "needs_counts"
    why =
      input.countsWhy ??
      (input.opening.kind !== "counted"
        ? SHELF_WHY[input.opening.kind]("the count the week before")
        : input.closing.kind !== "counted"
          ? SHELF_WHY[input.closing.kind]("this week's count")
          : null)
  } else {
    state = "compared"
  }
  return {
    ingredientId: item.ingredientId,
    name: item.name,
    rawName: item.rawName,
    state,
    why,
    bought,
    spend: input.bought.spend,
    skippedLines: input.bought.skippedLines,
    sold,
    opening,
    closing,
    unsized: input.opening.kind === "unsized" || input.closing.kind === "unsized",
    used,
    gap,
    diff,
    basis: gap ?? diff,
  }
}

export type BvsTotals = {
  items: number
  /** Rows with a bought-versus-sold figure (`basis`). */
  checked: number
  /** Of those, rows counted at both ends. */
  compared: number
  noBills: number
  noRecipe: number
  /** Checked rows with no price: in the list, not in the dollars. */
  unpriced: number
  /** Over the checked, priced rows only, so the three add up. Null when there are none. */
  boughtDollars: number | null
  soldDollars: number | null
  /** Σ basis dollars: bought (less any shelf change that was counted) minus sold. */
  basisDollars: number | null
}

export function totalsOf(rows: ReadonlyArray<BvsRow>): BvsTotals {
  const checked = rows.filter((r) => r.basis)
  const priced = checked.filter((r) => r.basis!.dollars != null)
  const sum = (f: (r: BvsRow) => number) => (priced.length ? priced.reduce((t, r) => t + f(r), 0) : null)
  return {
    items: rows.length,
    checked: checked.length,
    compared: rows.filter((r) => r.state === "compared").length,
    noBills: rows.filter((r) => r.state === "no_bills").length,
    noRecipe: rows.filter((r) => r.state === "no_recipe").length,
    unpriced: checked.length - priced.length,
    // "Bought" beside a counted shelf is what left the shelf, so it is `used` there.
    boughtDollars: sum((r) => (r.used ?? r.bought!).dollars ?? 0),
    soldDollars: sum((r) => r.sold!.dollars ?? 0),
    basisDollars: sum((r) => r.basis!.dollars ?? 0),
  }
}

/** Every item, biggest dollars first, either way; then the ones that cannot be checked. Nothing is flagged. */
export function rankRows(rows: ReadonlyArray<BvsRow>): BvsRow[] {
  const size = (r: BvsRow) => (r.basis ? Math.abs(r.basis.dollars ?? 0) : -1)
  return [...rows].sort(
    (a, b) =>
      Number(Boolean(b.basis)) - Number(Boolean(a.basis)) ||
      size(b) - size(a) ||
      b.spend - a.spend ||
      a.name.localeCompare(b.name),
  )
}

// ---------------------------------------------------------------------------
// A week for every store, and the company
// ---------------------------------------------------------------------------

export type CountMark = {
  id: string
  storeId: string
  at: Date
  by: string | null
  /** Ingredient id → the line. `whole` is false when a box on it has no size. */
  lines: ReadonlyMap<string, { qty: number; whole: boolean }>
}

/** A matched invoice line, already in the item's recipe unit (`qty` null when it would not convert). */
export type BillLine = {
  storeId: string | null
  ingredientId: string
  /** The invoice date, YYYY-MM-DD. */
  day: string
  qty: number | null
  spend: number
}

export type CountRef = { id: string; at: string; by: string | null }

export type BvsScope = {
  /** A store id, or "all". */
  id: string
  name: string
  /** "count": from the count the week before to this week's count. "week": Monday to Monday. */
  cut: "count" | "week"
  from: string
  to: string
  rows: BvsRow[]
  totals: BvsTotals
  opening: CountRef | null
  closing: CountRef | null
}

const ALL = "all"
/** A bill within this long before the span counts as "on file". */
const BILLS_ON_FILE_DAYS = 56

export function listWords(names: ReadonlyArray<string>): string {
  if (names.length <= 1) return names.join("")
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`
}

/** The business day a count belongs to: one finished at 1 am counted the day before. */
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

/** The store's last finished count inside [from, to). */
function countIn(counts: ReadonlyArray<CountMark>, storeId: string, from: Date, to: Date): CountMark | null {
  let best: CountMark | null = null
  for (const c of counts) {
    if (c.storeId !== storeId || c.at < from || c.at >= to) continue
    if (!best || c.at > best.at) best = c
  }
  return best
}

/**
 * One span of count weeks (`from` Monday 4 am to `to` Monday 4 am), for each
 * store and for the company.
 *
 * A store with a finished count in the span's last week and one in the week
 * before the span is cut at those two counts: orders between the two
 * instants, and bills dated after the first count's day up to the second's (a
 * delivery lands in the morning, a count happens at night). A store without
 * both is Monday to Monday, and has no "used".
 *
 * The company adds the stores, so a case one store handed another is in both
 * its "bought" and its shelves and cancels out. It is cut at the counts only
 * when every store is; otherwise it is Monday to Monday for all of them.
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
  now: Date
  counts: ReadonlyArray<CountMark>
  bills: ReadonlyArray<BillLine>
  hasRecipe: ReadonlySet<string>
  /** What a store's orders needed between two instants. */
  use: (storeId: string, from: Date, to: Date) => Use
}): { company: BvsScope; stores: BvsScope[] } {
  const { items, from, to, now } = input
  const end = to > now ? now : to
  const fromDay = businessDay(from)
  const toDay = businessDay(to)

  type Cut = { opening: CountMark | null; closing: CountMark | null; cut: boolean }
  const cuts = new Map<string, Cut>()
  for (const s of input.stores) {
    const opening = countIn(input.counts, s.id, input.before, from)
    const closing = countIn(input.counts, s.id, input.last ?? from, to)
    cuts.set(s.id, { opening, closing, cut: Boolean(opening && closing) })
  }

  const boughtIn = (storeId: string | null, ingredientId: string, inDay: (day: string) => boolean): Omit<BoughtRead, "onFile"> => {
    let qty = 0
    let spend = 0
    let skippedLines = 0
    for (const b of input.bills) {
      if (b.storeId !== storeId || b.ingredientId !== ingredientId || !inDay(b.day)) continue
      spend += b.spend
      if (b.qty == null) skippedLines++
      else qty += b.qty
    }
    return { qty, spend, skippedLines }
  }
  const weekDays = (day: string) => day >= fromDay && day < toDay

  // A store "has bills on file" for an item when one is dated in the span or
  // the eight weeks before it. Rarer than that and "bought nothing this week"
  // cannot be told from "the bills never reach us".
  const fileFrom = businessDay(new Date(from.getTime() - BILLS_ON_FILE_DAYS * 86_400_000))
  const onFile = new Set<string>()
  for (const b of input.bills) if (b.day >= fileFrom && b.day <= toDay) onFile.add(`${b.storeId ?? ""}|${b.ingredientId}`)

  /** One store's figures, cut at its counts or Monday to Monday. */
  const storeParts = (storeId: string, byCount: boolean) => {
    const c = cuts.get(storeId)!
    const cut = byCount && c.cut
    const a = cut ? c.opening!.at : from
    const b = cut ? c.closing!.at : end
    const inDay = cut
      ? ((lo: string, hi: string) => (day: string) => day > lo && day <= hi)(countDay(c.opening!.at), countDay(c.closing!.at))
      : weekDays
    return { c, cut, a, b, use: input.use(storeId, a, b), inDay }
  }

  const stores: BvsScope[] = input.stores.map((s) => {
    const p = storeParts(s.id, true)
    const rows = items.map((item) =>
      figureRow({
        item,
        hasRecipe: input.hasRecipe.has(item.ingredientId),
        bought: { onFile: onFile.has(`${s.id}|${item.ingredientId}`), ...boughtIn(s.id, item.ingredientId, p.inDay) },
        sold: p.use.get(item.ingredientId) ?? 0,
        opening: shelfOf(p.c.opening, item.ingredientId),
        closing: shelfOf(p.c.closing, item.ingredientId),
      }),
    )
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
    }
  })

  const allCut = input.stores.length > 0 && input.stores.every((s) => cuts.get(s.id)!.cut)
  const parts = input.stores.map((s) => ({ id: s.id, name: s.name, ...storeParts(s.id, allCut) }))
  const counted = input.stores.filter((s) => cuts.get(s.id)!.cut).length
  const companyRows = items.map((item) => {
    const id = item.ingredientId
    const bought: BoughtRead = { onFile: false, qty: 0, spend: 0, skippedLines: 0 }
    let sold = 0
    const add = (b: Omit<BoughtRead, "onFile">) => {
      bought.qty += b.qty
      bought.spend += b.spend
      bought.skippedLines += b.skippedLines
    }
    const without: string[] = []
    for (const p of parts) {
      if (!onFile.has(`${p.id}|${id}`)) without.push(p.name)
      add(boughtIn(p.id, id, p.inDay))
      sold += p.use.get(id) ?? 0
    }
    // A bill with no store on it is still the company's.
    add(boughtIn(null, id, weekDays))
    // Bought is the company's only when every store's bills are in it.
    bought.onFile = without.length === 0
    const billsWhy =
      without.length === 0
        ? undefined
        : without.length === parts.length
          ? "No bills on file at any store."
          : `No bills on file for ${listWords(without)}, so what the company bought is not complete.`
    const shelves = (which: "opening" | "closing"): ShelfRead => {
      const reads = parts.map((p) => shelfOf(p.c[which], id))
      const bad = reads.find((r) => r.kind !== "counted")
      if (bad) return bad
      return { kind: "counted", qty: reads.reduce((t, r) => t + (r.kind === "counted" ? r.qty : 0), 0) }
    }
    return figureRow({
      item,
      hasRecipe: input.hasRecipe.has(id),
      bought,
      sold,
      opening: allCut ? shelves("opening") : { kind: "no_count" },
      closing: allCut ? shelves("closing") : { kind: "no_count" },
      billsWhy,
      countsWhy: allCut
        ? undefined
        : `Needs two counts at every store: ${counted} of ${input.stores.length} ${input.stores.length === 1 ? "has" : "have"} both.`,
    })
  })

  return {
    company: {
      id: ALL,
      name: "All stores",
      cut: allCut ? "count" : "week",
      from: from.toISOString(),
      to: end.toISOString(),
      rows: rankRows(companyRows),
      totals: totalsOf(companyRows),
      opening: null,
      closing: null,
    },
    stores,
  }
}
