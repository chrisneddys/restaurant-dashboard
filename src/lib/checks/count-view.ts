import type { Layer } from "@/lib/counter/count-layers"
import type { CountWeekView } from "@/lib/inventory/count-week"
import { plainName } from "@/lib/counter/plain-names"

/**
 * What the count screens (`CountFlow`) are given for one store: each item's
 * name, picture and the boxes to fill in. Pure, so the crew routes build it on
 * the server and the owner's page builds it in the browser from the walk it
 * already loaded, and both show an item the same way.
 *
 * It is blind by construction: there is no field here for an expected
 * amount, a last count, a cost or a total in recipe units.
 */

/** Which picture stands for an item, by its invoice name. First match wins. */
const PHOTOS: Array<[RegExp, string]> = [
  [/ground beef/i, "beef"],
  [/potato roll/i, "rolls"],
  [/potato fry|\bfries\b/i, "frozenfries"],
  [/sauce cup/i, "saucecup"],
  [/house sauce/i, "sauce"],
  [/peppers whole yellow|yellow.*pepper/i, "peppers"],
  [/^syrup /i, "syrup"],
  [/foam hinged white 9x6/i, "foambox"],
  [/american cheese/i, "cheese"],
  [/pickle chip/i, "pickles"],
  [/\bonion\b/i, "onion"],
  [/\btomato/i, "tomato"],
  [/\blettuce\b/i, "lettuce"],
  [/soft serve/i, "softserve"],
  [/\bbutter\b/i, "butter"],
  [/shortening|fry oil/i, "oil"],
  [/coke mexican/i, "coke"],
  [/fanta mexican/i, "fanta"],
  [/sprite mexican/i, "sprite"],
  [/\bcup pet\b|20 oz c&d/i, "cups"],
  [/paper patty/i, "paper"],
]

/**
 * What the item is called on the phone, where `plainName` leaves two items
 * reading alike ("Ground beef" twice, for regular and halal) or still reading
 * like an invoice line. First match wins; anything else is `plainName`.
 */
const NAMES: Array<[RegExp, string]> = [
  [/ground beef.*halal|halal.*ground beef/i, "Halal ground beef"],
  [/ground beef/i, "Ground beef"],
  [/american cheese/i, "American cheese"],
  [/peppers whole yellow/i, "Yellow peppers"],
  [/pickle chip/i, "Pickle chips"],
  [/sauce cup/i, "House sauce cups"],
  [/syrup coca cola classic/i, "Coke syrup"],
  [/syrup diet coca cola/i, "Diet Coke syrup"],
  [/syrup coca cola zero/i, "Coke Zero syrup"],
  [/syrup sprite/i, "Sprite syrup"],
  [/syrup orange fanta/i, "Fanta syrup"],
  [/syrup pibb/i, "Pibb syrup"],
  [/syrup hi-c/i, "Hi-C fruit punch syrup"],
  [/syrup lemonade/i, "Lemonade syrup"],
  [/foam hinged white 9x6/i, "Foam box, 9 x 6"],
  [/paper patty/i, "Patty paper"],
]

export function countName(ingredientName: string): string {
  return NAMES.find(([re]) => re.test(ingredientName))?.[1] ?? plainName(ingredientName)
}

export function countPhoto(ingredientName: string): string | null {
  const hit = PHOTOS.find(([re]) => re.test(ingredientName))
  return hit ? `/count-photos/${hit[1]}.jpg` : null
}

export type CrewCountBox = {
  label: string
  /** "9 Bags" when this box holds a smaller one on the list; null otherwise. */
  holds: string | null
  /** Counted by how full it is: ¼, ½, ¾. */
  quarters: boolean
}

export type CrewCountItem = {
  id: string
  name: string
  area: string
  areaLabel: string
  photo: string | null
  boxes: CrewCountBox[]
  /** What is already saved for this item on the open count, or, once the week's count is sent, on that one. */
  values: number[] | null
  /** Changed on the count after it was sent. */
  changed?: boolean
  /** With `changed`: the numbers as they were sent (null: it was not entered then). `values` is what it holds now. */
  sent?: number[] | null
}

export type CrewCountView = {
  storeName: string
  /**
   * This week's count for the store is already finished: who by and which
   * day. While it is set there is nothing to count until next week; with
   * `countId`, an item on it can still be changed until the week turns over.
   */
  weekDone?: { by: string | null; day: string; date?: string; countId?: string } | null
  /**
   * Which week this count is for, said before the first item: "This
   * inventory is for the week ending Sun Dec 13", and when last week was
   * never counted, that this count fills it in, with the other week to pick.
   * Left out by an older server.
   */
  week?: CountWeekView | null
  countId: string | null
  items: CrewCountItem[]
}

const fmt = (n: number) => String(Math.round(n * 100) / 100)

/** The boxes to fill in for one item: one per layer, biggest first. */
export function countBoxes(layers: Layer[]): CrewCountBox[] {
  const labels = new Set(layers.map((l) => l.label.trim().toLowerCase()))
  return layers.map((l) => ({
    label: l.label,
    holds: !l.unsized && labels.has(l.of.trim().toLowerCase()) ? `${fmt(l.qty)} ${l.of}` : null,
    quarters: Boolean(l.quarters),
  }))
}
