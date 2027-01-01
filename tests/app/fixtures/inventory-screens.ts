import { SHELF_STATE_LABEL, type ShelfState } from "@/lib/counter/shelf-state"
import type { ShelfLine, SwitcherData } from "@/lib/counter/adapters/inventory-shelf"
import type { SetupData } from "@/lib/counter/adapters/count"
import type { MissingRow } from "@/lib/counter/inventory-home"
import { missingRow } from "./inventory-home"
import type { ItemView } from "@/lib/counter/adapters/inventory-item"

/**
 * Fixture data for the Inventory pages that hang off the home list (one
 * item, items and sizes), for the word test
 * (`inventory-words.test.tsx`). The sentences an adapter writes are written
 * here the way the adapter writes them, each state at least once, so a screen
 * is drawn down its branches: a fresh inventory, an old one, none, a box with
 * no size, an item with no price.
 */

const HW = { id: "s_hw", name: "Hollywood" }
const GL = { id: "s_gl", name: "Glendale" }

export const switcher: SwitcherData = { stores: [{ ...GL, toOrder: null }, { ...HW, toOrder: 2 }], total: 2 }

const line = (id: string, name: string, area: string, state: ShelfState, over: Partial<ShelfLine> = {}): ShelfLine => ({
  id, ingredientId: `i_${id}`, name, area, state, stateText: SHELF_STATE_LABEL[state],
  typed: "2 Cases + 1 Bags", amount: "76 lb", dollars: 120, notValued: null, notValuedWhy: null, belowZero: false, from: null,
  daysLeft: 4, orderAt: 2, runsOut: "Thu", order: "3 cases", when: "today", vendor: "Sysco", note: null,
  last: { day: "Sat Nov 21", typed: "3 Cases" }, ...over,
})

const LINES: ShelfLine[] = [
  line("beef", "Ground beef", "fridge", "order_now"),
  line("rolls", "Potato rolls", "frozen", "out", { typed: "0", amount: "0 each", dollars: 0, daysLeft: 0, note: "Everything on the inventory has been logged off since. No draft: no case size" }),
  line("fries", "Fries", "frozen", "order_soon", { from: "Sat Nov 21", note: "Read from the Sat Nov 21 inventory" }),
  line("sauce", "House sauce", "fridge", "ok"),
  line("cups", "20 oz cups", "packaging", "in_stock", { daysLeft: null, orderAt: null, runsOut: null, order: null, when: null }),
  line("cheese", "American cheese", "fridge", "cant_tell", { amount: null, dollars: null, notValued: "This inventory had a box with no size. Do it again", notValuedWhy: "size", note: "The latest inventory has a box with no size yet" }),
  line("pickles", "Pickle chips", "fridge", "cant_tell", { dollars: null, notValued: "No price on file yet", notValuedWhy: "price", belowZero: true, note: "On hand reads below zero since the inventory. A delivery may not be invoiced yet. Do it again" }),
  line("paper", "Patty paper", "packaging", "not_counted", { typed: null, amount: null, dollars: null, notValued: "Never on a finished inventory", notValuedWhy: "boxes", last: null, daysLeft: null, orderAt: null, runsOut: null, order: null, when: null, note: "Not on this inventory: added or changed since" }),
]

const gapRow = (id: string, name: string, over: Partial<MissingRow> = {}): MissingRow => missingRow({
  ingredientId: `i_${id}`, name, rawName: name.toLowerCase(), unit: "lb", start: 80, cameIn: 160, sold: 150, thrownOut: 2, expected: 88, found: 70, dollars: 63,
  linked: true, untold: false, ...over,
})

export function item(kind: "one" | "blank" | "all" | "gone" | "untold"): ItemView {
  const base: ItemView = {
    ...switcher,
    view: kind === "all" || kind === "gone" ? "all" : kind === "one" || kind === "untold" ? HW.id : GL.id,
    item: kind === "gone" ? null : { id: "i_beef", name: "Ground beef", fullName: "ground beef fine grnd 73/27 creekstone", hasPhoto: false, unit: "lb", areas: "Refrigeration" },
    one: null,
    byStore: [
      { ...GL, qty: null, amount: null, typed: null, day: null, state: "not_counted", stateText: SHELF_STATE_LABEL.not_counted, why: "not_counted", skip: true, older: false },
      { ...HW, qty: 76, amount: "76 lb", typed: "2 Cases + 1 Bags", day: "Fri Nov 27", state: "order_now", stateText: SHELF_STATE_LABEL.order_now, why: null, skip: false, older: false },
      { id: "s_vn", name: "Van Nuys", qty: null, amount: null, typed: "3 Chubs", day: "Mon Nov 9", state: "cant_tell", stateText: SHELF_STATE_LABEL.cant_tell, why: "no_size", skip: false, older: true },
    ],
    across: kind === "all" ? { amount: "76 lb", stores: 1 } : null,
    barDays: 7,
  }
  if (kind === "one") {
    base.one = {
      store: HW, lines: [LINES[0], { ...LINES[5], ingredientId: "i_beef", from: "Sat Nov 21" }], counted: "Fri Nov 27", skip: true, amount: "76 lb", worth: 285, perDay: "98 lb a day",
      sizes: ["1 Cases = 80 lb", "Chubs: no size yet"],
      gap: { from: "Sat Nov 21", to: "Fri Nov 27", row: gapRow("beef", "Ground beef"), verdict: "short" },
      gapWhy: null, box: { label: "cases", per: 80 },
      ordering: { ingredientId: "i_beef", name: "Ground beef", vendor: "Premier Meats", orders: 8, usually: "Mon, Thu", amount: "6 cases", last: "Fri Nov 27", every: "every 3 days" },
      order: { amount: "3 cases", vendor: "Premier Meats", out: false }, orderWhy: null,
    }
  }
  if (kind === "untold") {
    // 20 oz cups at Hollywood: more was used than the app knows came in, so "should have" is −1,303.
    const cups = gapRow("cups", "20 oz cups", {
      unit: "each", start: 400, cameIn: 1000, sold: 2703, thrownOut: 0,
      expected: -1303, found: 2100, dollars: -135.45, untold: true,
    })
    base.item = { id: "i_cups", name: "20 oz cups", fullName: "cup paper 20 oz", hasPhoto: false, unit: "each", areas: "Dry storage" }
    base.one = {
      store: HW, lines: [{ ...LINES[3], ingredientId: "i_cups", name: "20 oz cups", state: "order_soon", stateText: "Order soon", when: "Order by Thu Dec 10", order: "2 cases", daysLeft: 3.5 }],
      counted: "Mon Dec 7", skip: false, amount: "2,100 each", worth: 84, perDay: "600 each", sizes: [],
      gap: { from: "Mon Nov 30", to: "Mon Dec 7", row: cups, verdict: null }, gapWhy: null, box: null, ordering: null,
      order: null, orderWhy: "Not on To order: there is enough until the next order.",
    }
  }
  if (kind === "blank") {
    base.one = { store: GL, lines: [LINES[7]], counted: null, skip: true, amount: null, worth: null, perDay: null, sizes: [], gap: null, gapWhy: "one_count", box: null, ordering: null, order: null, orderWhy: "Can't tell until Glendale's inventory is finished." }
  }
  return base
}

export function setup(withItems: boolean): SetupData {
  return {
    stores: [HW, GL],
    items: withItems
      ? [
          { id: "ci1", ingredientId: "i_beef", name: "ground beef fine grnd 73/27 creekstone", rawName: "ground beef fine grnd 73/27 creekstone", hasPhoto: false, place: "fridge", places: ["freezer", "fridge", "dry", "drinks"], area: "fridge", unit: "lb", unitWord: "lb", units: ["lb", "oz"], said: "bottles", notBuying: [], layers: [{ label: "Cases", qty: 80, of: "lb", per: 80 }, { label: "Chubs", qty: 0, of: "lb", per: 0, unsized: true }] },
          { id: "ci2", ingredientId: "i_rolls", name: "martins bread potato roll", rawName: "martins bread potato roll", hasPhoto: false, place: "freezer", places: ["freezer", "fridge", "dry", "drinks"], area: "frozen", unit: "each", unitWord: "each", units: ["each"], said: "bottles", notBuying: [], layers: [{ label: "Cases", qty: 9, of: "Bags", per: 72 }, { label: "Bags", qty: 8, of: "each", per: 8 }] },
        ]
      : [],
    options: [{ id: "i_fries", name: "lamb potato fry ss 1/4 stealth", fullName: "lamb potato fry ss 1/4 stealth", spend: 4200, inRecipes: true, places: ["freezer", "fridge", "dry", "drinks"] }, { id: "i_oil", name: "sysco reliable shortening fry", fullName: "sysco reliable shortening fry", spend: 900, inRecipes: false, places: ["freezer", "fridge", "dry", "drinks"] }],
  }
}
