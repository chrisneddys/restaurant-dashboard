/**
 * Where an item is entered, in the four words people use: Freezer, Fridge,
 * Dry shelf, Drinks. Worked out from `CountItem.area` (today's sections and
 * the first four it shipped with) and the item's name, never stored. Every
 * page that shows a place asks here, so none can disagree.
 */
export type Place = "freezer" | "fridge" | "dry" | "drinks" | "line"

/** In walk order. `line` is only shown when an item is kept there. */
export const PLACES: readonly { id: Place; label: string; es: string }[] = [
  { id: "freezer", label: "Freezer", es: "Congelador" },
  { id: "fridge", label: "Fridge", es: "Refri" },
  { id: "dry", label: "Dry shelf", es: "Bodega" },
  { id: "drinks", label: "Drinks", es: "Bebidas" },
  { id: "line", label: "Line", es: "Línea" },
]

const BY_AREA: Record<string, Place> = {
  freezer: "freezer",
  frozen: "freezer",
  walk_in: "fridge",
  fridge: "fridge",
  dry: "dry",
  packaging: "dry",
  cleaning: "dry",
  drinks: "drinks",
  line: "line",
}

/** Bottles, cans and soda syrup. Dessert syrup (chocolate, strawberry) is not a drink. */
const DRINK = /\b(coke|coca[- ]?cola|fanta|sprite|pibb|hi-?c|dr\.? pepper|lemonade|soda|syrup box(es)?|(bottled|spring) water)\b/i
/** "Soda cups" and "syrup pump" are kept on the shelf, not with the drinks. */
const NOT_DRINK = /\b(cups?|lids?|straws?|pumps?|baking)\b/i

export function placeOf(item: { area: string; name: string }): Place {
  if (item.area !== "drinks" && DRINK.test(item.name) && !NOT_DRINK.test(item.name)) return "drinks"
  return BY_AREA[item.area] ?? "dry"
}

/** The area that is stored for an item kept in a place. */
const AREA_OF = { freezer: "frozen", fridge: "fridge", dry: "dry", drinks: "drinks" } as const
export type StoredPlace = keyof typeof AREA_OF

export const areaOf = (place: StoredPlace): string => AREA_OF[place]

/**
 * The places an item can be moved to: those that read back as themselves once
 * saved. A soda reads as a drink wherever it is put, so Drinks is all it gets.
 */
export function placesFor(name: string): StoredPlace[] {
  return (Object.keys(AREA_OF) as StoredPlace[]).filter((p) => placeOf({ area: AREA_OF[p], name }) === p)
}
