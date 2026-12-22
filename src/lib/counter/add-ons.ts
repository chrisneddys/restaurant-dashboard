import { count, money, pct, unitCost } from "@/lib/counter/format"
import { ingredientPhoto } from "@/lib/counter/ingredient-photos"
import { photoFrame, type PhotoFrame } from "@/lib/counter/menu-photos"

/**
 * Toppings and add-ons: the one function that owns what they cost.
 *
 * Produce like lettuce, tomato and onion is not in the burger recipes on this
 * account. It comes in through the modifiers the register rings on top ("Add
 * Lettuce", "Chris Way", "Loaded"), and the COGS materializer adds each one's
 * recipe cost to the plate it was rung on. That cost was inside every plate
 * cost and named on no page (owner, 2026-12-06). Recipes (its Toppings tab)
 * and Menu (its Add-ons board) both print it, so both call `addOnsOf` here; how often each was rung is
 * `adapters/add-on-uses.ts`.
 *
 * Each add-on is costed at today's prices (its recipe walk) times how often it
 * was rung over the range, counted the way the materializer counts it: per
 * plate, sub-item quantity x item quantity.
 */

/** "Mod: Remove Cheese", "Mod: No Pickles" — the materializer prices these off the parent plate. */
export const REMOVAL_NAME = /^\s*mod:\s*(?:remove|no)\s+/i
/** A recipe costing less than this per serving is treated as costing nothing. */
const ZERO_COST = 0.005

/**
 * Whether a recipe is an add-on. Category "Modifier" alone misses the biggest
 * one: "Loaded" is filed under "Upgrade Your Fries" and "Make it a Triple"
 * under "Slider #1 Mods" (measured 2026-12-06: Loaded was rung 3,344 times in
 * 30 days, about $3.8k). So anything the register rang as a modifier counts,
 * except a drink or a shake: the one picked in a Meal Deal is rung the same way
 * (measured 2026-12-06: the only non-modifier recipes mapped to sub-items are
 * Loaded, Add Cheese, Make it a Triple and the three 20 oz shakes), and it is
 * listed with the drinks.
 */
const NOT_ADD_ONS = new Set(["drinks", "shakes"])

export function isAddOn(category: string, uses: number): boolean {
  const c = category.trim().toLowerCase()
  if (c === "modifier") return true
  return uses > 0 && !NOT_ADD_ONS.has(c)
}

/** A recipe as the add-on builder needs it. */
export interface AddOnRecipe {
  id: string
  name: string
  category: string
  /** Ingredient lines on the recipe. */
  lines: number
  /** Today's walk, per serving. Null when the walk failed. */
  cost: number | null
  /** The walk could not price every line. */
  partial: boolean
  /** The walk produced nothing and fell back to the hand-set figure. */
  emptyWalk: boolean
  /** No ingredients and no cost set by hand: started and never finished, so its $0 is not a cost. */
  blank?: boolean
  /** Uses over the range. */
  uses: number
}

export type AddOnKind = "adds" | "hand" | "nothing" | "removes" | "missing"

export interface AddOnRow {
  key: string
  name: string
  /** "3,344 rung" or "not rung in range". */
  detail: string
  /** What one costs, in words when it is not a plain price. */
  each: string
  /** Over the range, or "—" when it carries no cost of its own. */
  total: string
  /** Over the range, for the tile's bar. 0 for removals and unpriced ones. */
  spend: number
  /** 0..1 of the largest add-on's spend. */
  share: number
  uses: number
  kind: AddOnKind
  photo: PhotoFrame | null
  href: string
  tone: "good" | "warn" | "bad"
}

export interface AddOns {
  sentence: string
  big: { label: string; value: string; sub: string }
  rows: AddOnRow[]
  /** Rung over the range with no price behind them. */
  unpriced: number
  /** Uses rung on modifiers with no recipe. */
  unmapped: number
}

/**
 * The shot for an add-on. Single toppings use the ingredient's own photo;
 * bundles use the dish they make. Names are matched without the "Mod:" prefix
 * and in any case, so "Mod: Add Pickle" and "Extra Pickles" both find pickles.
 */
const PHOTO_RULES: Array<[RegExp, () => PhotoFrame | null]> = [
  [/chris'?s way/i, () => photoFrame("Double Slider", "chris")],
  [/eddy'?s way/i, () => photoFrame("Double Slider", "eddy")],
  [/^loaded/i, () => photoFrame("Loaded Fries")],
  [/triple/i, () => photoFrame("Triple Slider")],
  [/reverse bun/i, () => photoFrame("The Reverse Bun")],
  [/grilled onion|raw & grilled/i, () => grilledOnion],
  [/onion/i, () => ingredientPhoto("packer onion sweet fresh")],
  [/lettuce/i, () => ingredientPhoto("packer lettuce boston hydroponic")],
  [/tomato/i, () => ingredientPhoto("imported fresh tomato bulk 5x6 fresh")],
  [/pickle/i, () => ingredientPhoto('pickle chips sandwich cut 1/8"')],
  [/sauce/i, () => ingredientPhoto("chris & eddy's house sauce")],
  [/cheese/i, () => ingredientPhoto("american cheese yellow 160")],
  [/chil(e|i)/i, () => photoFrame("Side of Yellow Chilies")],
  [/halal|meat|patty/i, () => ingredientPhoto("ground beef fine grnd 73/27 creekstone")],
]

/** Generated for the add-ons board (Higgsfield, 2026-12-06), same white sweep as the rest. */
const grilledOnion: PhotoFrame = {
  thumb: "/ingredient-photos/grilled-onion-thumb.webp",
  full: "/ingredient-photos/grilled-onion.webp",
  focus: 50,
  zoom: 100,
}

export function addOnPhoto(name: string): PhotoFrame | null {
  const bare = displayName(name)
  for (const [re, f] of PHOTO_RULES) if (re.test(bare)) return f()
  return null
}

const displayName = (name: string) => name.replace(/^\s*mod:\s*/i, "").trim()

export function addOnsOf(input: {
  recipes: AddOnRecipe[]
  unmappedUses: number
  /** Food cost booked over the range, for the share in the sentence. */
  booked: number
  rangeLabel: string
}): AddOns {
  const { rangeLabel } = input
  const toppings = input.recipes.filter((r) => isAddOn(r.category, r.uses))
  const removal = (r: AddOnRecipe) => REMOVAL_NAME.test(r.name)
  // A modifier with no ingredient lines prices from its hand-set figure ("Extra
  // Crispy" adds nothing; "Loaded Plain" is a credit). That is a real number,
  // but it is not an ingredient price, so it is labelled as what it is.
  const handSet = (r: AddOnRecipe) => r.emptyWalk && r.lines === 0
  const priced = (r: AddOnRecipe) => !removal(r) && r.cost !== null && !r.partial && !r.blank
  const spendOf = (r: AddOnRecipe) => (priced(r) ? r.uses * (r.cost as number) : 0)
  const spend = toppings.reduce((t, r) => t + spendOf(r), 0)
  const rung = toppings.filter((r) => r.uses > 0)
  const unpriced = rung.filter((r) => !removal(r) && !priced(r))
  const unmapped = Math.round(input.unmappedUses)
  const top = Math.max(0, ...toppings.map(spendOf))

  const ordered = [...toppings].sort((a, b) => {
    const diff = spendOf(b) - spendOf(a)
    return diff !== 0 ? diff : b.uses - a.uses || a.name.localeCompare(b.name)
  })
  const biggest = ordered.find((r) => spendOf(r) > 0)

  const share = input.booked > 0 ? spend / input.booked : null
  return {
    sentence:
      rung.length === 0
        ? `No topping or add-on was rung over ${rangeLabel}.`
        : `Toppings and add-ons rung on plates came to ${money(spend)} over ${rangeLabel} at ` +
          `today's prices` +
          (share !== null ? `, ${pct(share)} of the food cost booked` : "") +
          "." +
          (biggest ? ` ${displayName(biggest.name)} costs the most, at ${money(spendOf(biggest))}.` : "") +
          ` Lettuce, tomato and onion are costed here, because they only reach a plate when ` +
          `someone adds them.` +
          (unmapped > 0
            ? ` ${count(unmapped)} more ${unmapped === 1 ? "was" : "were"} rung on add-ons with no ` +
              `recipe yet, costed at nothing, so this is the least it came to.`
            : ""),
    big: {
      label: "Toppings and add-ons",
      value: money(spend),
      sub: `${count(rung.length)} rung over ${rangeLabel}`,
    },
    rows: ordered.map((r) => {
      const missing = !removal(r) && !priced(r)
      const cost = r.cost as number
      const kind: AddOnKind = removal(r)
        ? "removes"
        : missing
          ? "missing"
          : handSet(r)
            ? Math.abs(cost) < ZERO_COST
              ? "nothing"
              : "hand"
            : "adds"
      const each =
        kind === "removes"
          ? "Taken off the plate"
          : kind === "missing"
            ? "Missing a price"
            : kind === "nothing"
              ? "Adds nothing"
              : kind === "hand"
                ? cost < 0
                  ? `${unitCost(-cost)} credit, set by hand`
                  : `${unitCost(cost)} set by hand`
                : unitCost(cost)
      const s = spendOf(r)
      return {
        key: r.id,
        name: displayName(r.name),
        detail: r.uses > 0 ? `${count(Math.round(r.uses))} rung` : "not rung in range",
        each,
        total: kind === "removes" || kind === "missing" ? "—" : money(s),
        spend: s,
        share: top > 0 && s > 0 ? s / top : 0,
        uses: r.uses,
        kind,
        photo: addOnPhoto(r.name),
        href: `/dashboard/recipes/${r.id}`,
        tone: missing && r.uses > 0 ? "bad" : "good",
      }
    }),
    unpriced: unpriced.length,
    unmapped,
  }
}
