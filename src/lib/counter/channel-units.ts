/**
 * How many sliders, fries, drinks, shakes and grilled cheeses each channel
 * sold in a week: the count the owner used to do by hand (issue #422), with
 * the owner's rules (2026-12-06). Pure: `adapters/product-mix-channels.ts`
 * loads the rows.
 *
 * - Restaurant is the register and our own website; Uber and DoorDash are
 *   themselves. Grubhub is left out.
 * - A week runs Monday 5 am to Monday 5 am, so an order after midnight
 *   belongs to the night before.
 * - Every burger is one slider, whatever its patties. A grilled cheese is its
 *   own line and never a slider.
 * - A combo counts as what its recipe is made of. A meal deal's drink is not
 *   in its recipe, because the guest picks it: it comes from the order's
 *   "Combo Drink choice" line.
 */

export const UNIT_KINDS = ["sliders", "fries", "drinks", "shakes", "grilledCheese"] as const
export type UnitKind = (typeof UNIT_KINDS)[number]

export const UNIT_LABEL: Record<UnitKind, string> = {
  sliders: "Sliders",
  fries: "Fries",
  drinks: "Drinks",
  shakes: "Shakes",
  grilledCheese: "Grilled cheese",
}

export const SALES_CHANNELS = ["restaurant", "uber", "doordash"] as const
export type SalesChannel = (typeof SALES_CHANNELS)[number]

/** Otter's order platforms, by the owner's three channels. */
export const CHANNEL_OF_PLATFORM: Readonly<Record<string, SalesChannel>> = {
  "css-pos": "restaurant",
  "d2c-eater-website": "restaurant",
  ubereats: "uber",
  doordash: "doordash",
}

/** The order's own line for a meal deal's drink. */
export const COMBO_DRINK_HEADER = "Combo Drink choice"

export const WEEKS_SHOWN = 8
/** The business day turns over at 5 am: last orders are around 2 am, first around 10. */
export const TURNOVER_HOURS = 5

const HOUR_MS = 3_600_000
const DAY_MS = 24 * HOUR_MS

export type Units = Record<UnitKind, number>

export interface UnitRecipe {
  id: string
  itemName: string
  category: string
  /** The recipes it is made of. */
  parts: Array<{ recipeId: string; quantity: number }>
}

const none = (): Units => ({ sliders: 0, fries: 0, drinks: 0, shakes: 0, grilledCheese: 0 })

/** What a recipe with no counted part of its own is, or null when it is none of the five. */
function kindOf(r: UnitRecipe): UnitKind | null {
  const category = r.category.trim().toLowerCase()
  if (category === "drinks") return "drinks"
  if (category === "shakes") return "shakes"
  // A combo is only ever its parts; its name says "fries" or "slider" too.
  if (category.includes("combo")) return null
  const name = r.itemName.trim().toLowerCase()
  if (name.endsWith("grilled cheese")) return "grilledCheese"
  if (name.endsWith("fries")) return "fries"
  if (/(^|\s)(slider|quad)$/.test(name)) return "sliders"
  return null
}

/** What one of each recipe counts as, through every level of its parts. */
export function unitsPerRecipe(recipes: UnitRecipe[]): Map<string, Units> {
  const byId = new Map(recipes.map((r) => [r.id, r]))
  const done = new Map<string, Units>()
  const walk = (id: string, above: ReadonlySet<string>): Units => {
    const known = done.get(id)
    if (known) return known
    const recipe = byId.get(id)
    const total = none()
    // A recipe that contains itself is broken data, not a reason to hang.
    if (!recipe || above.has(id)) return total
    const path = new Set(above).add(id)
    let counted = false
    for (const part of recipe.parts) {
      const inner = walk(part.recipeId, path)
      for (const k of UNIT_KINDS) {
        if (inner[k] === 0) continue
        total[k] += inner[k] * part.quantity
        counted = true
      }
    }
    if (!counted) {
      const kind = kindOf(recipe)
      if (kind) total[kind] = 1
    }
    done.set(id, total)
    return total
  }
  for (const r of recipes) walk(r.id, new Set())
  return done
}

export interface UnitWeek {
  /** The Monday it starts on, "2026-11-23". */
  key: string
  units: Record<SalesChannel, Units>
  /** Menu sales before tips, tax and promotions. */
  sales: Record<SalesChannel, number>
  /** Items sold with no recipe linked, so they are in no line above. */
  unlinked: number
}

export interface ChannelRows {
  items: Array<{ week: string; storeId: string; platform: string; name: string; qty: number }>
  /** The drinks picked inside a combo. */
  comboDrinks: Array<{ week: string; platform: string; shake: boolean; qty: number }>
  sales: Array<{ week: string; platform: string; amount: number }>
  mappings: Array<{ storeId: string; otterItemName: string; recipeId: string }>
  recipes: UnitRecipe[]
}

/** The last full weeks, oldest first, on the restaurant's wall clock read as UTC. */
export function weekWindow(wallClock: Date): { keys: string[]; from: Date; to: Date } {
  const day = new Date(wallClock.getTime() - TURNOVER_HOURS * HOUR_MS)
  const midnight = Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate())
  const sinceMonday = (day.getUTCDay() + 6) % 7
  const thisMonday = midnight - sinceMonday * DAY_MS
  const keys = Array.from({ length: WEEKS_SHOWN }, (_, i) =>
    new Date(thisMonday - (WEEKS_SHOWN - i) * 7 * DAY_MS).toISOString().slice(0, 10),
  )
  return {
    keys,
    from: new Date(thisMonday - WEEKS_SHOWN * 7 * DAY_MS + TURNOVER_HOURS * HOUR_MS),
    to: new Date(thisMonday + TURNOVER_HOURS * HOUR_MS),
  }
}

export function countChannelWeeks(keys: string[], rows: ChannelRows): UnitWeek[] {
  const weeks = new Map<string, UnitWeek>(
    keys.map((key) => [
      key,
      {
        key,
        units: { restaurant: none(), uber: none(), doordash: none() },
        sales: { restaurant: 0, uber: 0, doordash: 0 },
        unlinked: 0,
      },
    ]),
  )
  const per = unitsPerRecipe(rows.recipes)
  const recipeOf = new Map(rows.mappings.map((m) => [`${m.storeId}|${m.otterItemName}`, m.recipeId]))

  for (const r of rows.items) {
    const week = weeks.get(r.week)
    const channel = CHANNEL_OF_PLATFORM[r.platform]
    if (!week || !channel) continue
    const recipeId = recipeOf.get(`${r.storeId}|${r.name}`)
    const one = recipeId === undefined ? undefined : per.get(recipeId)
    if (!one) {
      week.unlinked += r.qty
      continue
    }
    for (const k of UNIT_KINDS) week.units[channel][k] += one[k] * r.qty
  }
  for (const r of rows.comboDrinks) {
    const week = weeks.get(r.week)
    const channel = CHANNEL_OF_PLATFORM[r.platform]
    if (week && channel) week.units[channel][r.shake ? "shakes" : "drinks"] += r.qty
  }
  for (const r of rows.sales) {
    const week = weeks.get(r.week)
    const channel = CHANNEL_OF_PLATFORM[r.platform]
    if (week && channel) week.sales[channel] += r.amount
  }
  return keys.map((k) => weeks.get(k)!)
}
