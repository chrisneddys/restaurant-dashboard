import type { CrewCountItem } from "@/lib/checks/count-view"
import { nameMatch } from "@/lib/checks/count-words"
import { PLACES, placeOf, type Place } from "@/lib/inventory/places"
import { nameOf, sayNumber, unitOf } from "@/components/count-flow/numbers"
import type { CountText } from "@/components/count-flow/text"
import { sayValues, type CrewText } from "./words"

/**
 * What the inventory stops at: one item, or every soda syrup at once. The
 * syrups stand in one rack and are entered in half boxes, so the ones
 * in that one box share a screen; each is still its own item, saved by itself.
 */
export type Stop = { id: string; place: Place; items: CrewCountItem[] }
export type Done = Record<string, number[]>

export const SYRUPS = "syrups"
/** One row holds one number, so a syrup with a second box size gets the item screen, where each size is asked for. */
const isSyrup = (i: CrewCountItem) => i.boxes.length === 1 && /\bsyrup\b/i.test(i.name) && placeOf(i) === "drinks"

/** The stops in walk order, place by place. `apart` keeps the syrups as items of their own. */
export function stopsOf(items: CrewCountItem[], apart = false): Stop[] {
  const single = apart ? [] : items.filter(isSyrup)
  // One screen has one row each, so they have to come in the same box.
  const syrups = single.filter((i) => i.boxes[0].label === single[0].boxes[0].label)
  const together = syrups.length > 1
  // Their one screen comes where the first of them stands on the owner's list.
  const all: Stop[] = items.flatMap((i): Stop[] => {
    if (!together || !syrups.includes(i)) return [{ id: i.id, place: placeOf(i), items: [i] }]
    return i === syrups[0] ? [{ id: SYRUPS, place: "drinks", items: syrups }] : []
  })
  return PLACES.flatMap((p) => all.filter((s) => s.place === p.id))
}

export const isDone = (s: Stop, done: Done) => s.items.every((i) => done[i.id])

/** The next stop to do after this one: down the list, then from its top; ones skipped this round wait for the last look. */
export function nextStop(stops: Stop[], done: Done, after: string | null, skipped: readonly string[] = []): Stop | null {
  const at = stops.findIndex((s) => s.id === after)
  const open = (s: Stop) => s.id !== after && !isDone(s, done) && !skipped.includes(s.id)
  return stops.slice(at + 1).find(open) ?? stops.find(open) ?? null
}

export type PlaceState = { id: Place; label: string; es: string; total: number; done: number }

/** The places on this list, in walk order, with how many of each one's items are done. */
export function placesOf(stops: Stop[], done: Done): PlaceState[] {
  return PLACES.flatMap((p) => {
    const items = stops.filter((s) => s.place === p.id).flatMap((s) => s.items)
    return items.length ? [{ ...p, total: items.length, done: items.filter((i) => done[i.id]).length }] : []
  })
}

export const placeName = (p: { label: string; es: string }, t: CountText) => (t.code === "es" ? p.es : p.label)
export const placeWord = (id: Place, t: CountText) => placeName(PLACES.find((p) => p.id === id)!, t)

export function stopName(s: Stop, t: CountText, x: CrewText): { main: string; sub: string | null } {
  return s.items.length > 1 ? { main: x.syrups, sub: null } : nameOf(s.items[0], t)
}

/** "Coke", from "Coke syrup" or "Jarabe de Coca". */
export const flavorOf = (i: CrewCountItem, t: CountText) => nameOf(i, t).main.replace(/\s*\bsyrup\b/i, "").replace(/^jarabe de\s+/i, "")

/** What is entered for a stop, in a line. */
export function stopLine(s: Stop, done: Done, t: CountText, x: CrewText): string {
  if (s.items.length === 1) return done[s.id] ? sayValues(s.items[0], done[s.id], t) : t.notYet
  const some = s.items.filter((i) => done[i.id])
  if (!some.length) return x.flavors(s.items.length)
  if (some.length < s.items.length) return x.of(some.length, s.items.length)
  const n = some.reduce((sum, i) => sum + (done[i.id][0] ?? 0), 0)
  return n ? `${sayNumber(n)} ${unitOf(s.items[0], s.items[0].boxes[0].label, n, t).toLowerCase()}` : t.noneBtn
}

/** The stops with an item whose English or Spanish name has what was typed in it: as typed first, then one letter out. */
export function findStops(stops: Stop[], typed: string): Stop[] {
  const how = (s: Stop) => Math.max(...s.items.map((i) => nameMatch(i.name, typed)))
  return [2, 1].flatMap((n) => stops.filter((s) => how(s) === n))
}
