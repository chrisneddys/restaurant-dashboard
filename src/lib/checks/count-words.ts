/**
 * The count in Spanish: what each item and each box is called in the
 * kitchen, beside `count-view.ts`. Pure, keyed by the English the phone is
 * already sent, so nothing new travels and a name not listed here simply
 * stays in English.
 *
 * These are first-pass kitchen words (Mexican Spanish, the way the crew at
 * the stores talk). The owner should read them once and change any that are
 * said differently on the line.
 */

const ITEMS: Record<string, string> = {
  "fries": "Papas fritas",
  "potato rolls": "Pan de papa",
  "halal ground beef": "Carne molida halal",
  "ground beef": "Carne molida",
  "lettuce": "Lechuga",
  "tomatoes": "Tomates",
  "onions": "Cebollas",
  "american cheese": "Queso americano",
  "house sauce": "Salsa de la casa",
  "house sauce cups": "Vasitos de salsa de la casa",
  "yellow peppers": "Chiles amarillos",
  "pickle chips": "Pepinillos en rodajas",
  "butter": "Mantequilla",
  "soft serve mix": "Mezcla para nieve suave",
  "fry oil": "Aceite para freír",
  "mexican coke": "Coca mexicana",
  "mexican fanta": "Fanta mexicana",
  "mexican sprite": "Sprite mexicana",
  "coke syrup": "Jarabe de Coca",
  "diet coke syrup": "Jarabe de Coca de dieta",
  "coke zero syrup": "Jarabe de Coca Zero",
  "sprite syrup": "Jarabe de Sprite",
  "fanta syrup": "Jarabe de Fanta",
  "pibb syrup": "Jarabe de Pibb",
  "hi-c fruit punch syrup": "Jarabe de Hi-C ponche de frutas",
  "lemonade syrup": "Jarabe de limonada",
  "foam box, 9 x 6": "Caja de unicel, 9 x 6",
  "patty paper": "Papel para carne",
  "20 oz cups": "Vasos de 20 oz",
}

/** The owner's box label (always plural) to the Spanish for one and for many. */
const UNITS: Record<string, [one: string, many: string]> = {
  "cases": ["Caja", "Cajas"],
  "boxes": ["Caja", "Cajas"],
  "bags": ["Bolsa", "Bolsas"],
  "chubs": ["Rollo", "Rollos"],
  "trays": ["Charola", "Charolas"],
  "trays of patties": ["Charola de tortas", "Charolas de tortas"],
  "trays of sliced onions": ["Charola de cebolla rebanada", "Charolas de cebolla rebanada"],
  "trays of chopped onions": ["Charola de cebolla picada", "Charolas de cebolla picada"],
  "heads": ["Cabeza", "Cabezas"],
  "sleeves": ["Paquete", "Paquetes"],
  "cases of sauce bags": ["Caja de bolsas de salsa", "Cajas de bolsas de salsa"],
  "loose sauce bags": ["Bolsa de salsa suelta", "Bolsas de salsa sueltas"],
  "sauce bottles": ["Botella de salsa", "Botellas de salsa"],
  "buckets": ["Cubeta", "Cubetas"],
  "jars": ["Frasco", "Frascos"],
  "sticks": ["Barra", "Barras"],
  "cartons": ["Cartón", "Cartones"],
  "bottles": ["Botella", "Botellas"],
  "cans": ["Lata", "Latas"],
  "packs": ["Paquete", "Paquetes"],
  "rolls": ["Rollo", "Rollos"],
}

const key = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ")

/** The item's Spanish name, or null when it has none yet (the screen then shows the English). */
export function countNameEs(name: string): string | null {
  return ITEMS[key(name)] ?? null
}

/**
 * A box label in Spanish, for `n` of it; null when it has none yet. "Cases"
 * and "Boxes" are both "Cajas", so on an item that has both (patty paper)
 * the smaller one, the box, is said as "Cajitas".
 */
export function unitEs(label: string, n: number, siblings: ReadonlyArray<string> = []): string | null {
  const k = key(label)
  const hit = UNITS[k]
  if (!hit) return null
  if (k === "boxes" && siblings.some((s) => key(s) === "cases")) return n === 1 ? "Cajita" : "Cajitas"
  return n === 1 ? hit[0] : hit[1]
}

/** Lower case with the accents off, so "limon" finds "limón" and "COKE" finds "Coke". */
export function findKey(s: string): string {
  return s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim()
}

/** Whether what was typed is anywhere in the item's English or Spanish name. */
export function nameMatches(name: string, typed: string): boolean {
  const q = findKey(typed)
  if (!q) return false
  return findKey(name).includes(q) || findKey(countNameEs(name) ?? "").includes(q)
}

/** Every Spanish word in this file, for the test that reads all of them. */
export function everyWordEs(): string[] {
  return [...Object.values(ITEMS), ...Object.values(UNITS).flat(), "Cajita", "Cajitas"]
}
