import { COUNT_AREAS } from "@/lib/counter/count-layers"
import { PLACES, placeOf } from "@/lib/inventory/places"

/**
 * The order the list is walked in, for the crew and for the owner: place by
 * place, and inside a place in the order the owner dragged it to.
 *
 * `sortOrder` used to count inside one area, and a place can hold several (Dry
 * shelf is dry storage, packaging and cleaning), so two of those numbers from
 * different areas say nothing about each other. An order set by dragging
 * counts across the whole place and is numbered from `PLACED` up. Rows still
 * on the older numbers keep their old order, area by area, ahead of any
 * placed one, so nothing moves until somebody moves it.
 */
export const PLACED = 100_000

type Walked = { area: string; name: string; sortOrder: number }

const PLACE_AT = new Map(PLACES.map((p, i) => [p.id, i]))
const AREA_AT = new Map<string, number>(COUNT_AREAS.map((a, i) => [a.id, i]))

export function byWalk(a: Walked, b: Walked): number {
  const place = (x: Walked) => PLACE_AT.get(placeOf(x)) ?? PLACES.length
  const area = (x: Walked) => (x.sortOrder >= PLACED ? COUNT_AREAS.length + 1 : (AREA_AT.get(x.area) ?? COUNT_AREAS.length))
  return place(a) - place(b) || area(a) - area(b) || a.sortOrder - b.sortOrder
}

/** The number each item gets when a place is put in this order. */
export const placedOrder = (ids: readonly string[]) => ids.map((id, i) => ({ id, sortOrder: PLACED + (i + 1) * 10 }))
