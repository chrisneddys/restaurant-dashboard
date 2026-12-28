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
  "soft serve mix": "Mezcla para helado suave",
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
  "hi-c syrup": "Jarabe de Hi-C ponche de frutas",
  "lemonade syrup": "Jarabe de limonada",
  "foam boxes 9 x 6": "Cajas de unicel, 9 x 6",
  "patty paper": "Papel para hamburguesa",
  "20 oz cups": "Vasos de 20 oz",
}

/** The owner's box label (always plural) to the Spanish for one and for many. */
const UNITS: Record<string, [one: string, many: string]> = {
  "cases": ["Caja", "Cajas"],
  "boxes": ["Caja", "Cajas"],
  "bags": ["Bolsa", "Bolsas"],
  "chubs": ["Rollo", "Rollos"],
  "trays": ["Charola", "Charolas"],
  "trays of patties": ["Charola de carne para hamburguesa", "Charolas de carne para hamburguesa"],
  "trays of sliced onions": ["Charola de cebolla rebanada", "Charolas de cebolla rebanada"],
  "trays of chopped onions": ["Charola de cebolla picada", "Charolas de cebolla picada"],
  "heads": ["Cabeza", "Cabezas"],
  "sleeves": ["Paquete", "Paquetes"],
  "cases of sauce bags": ["Caja de bolsas de salsa", "Cajas de bolsas de salsa"],
  "loose sauce bags": ["Bolsa de salsa suelta", "Bolsas de salsa sueltas"],
  "sauce bottles": ["Botella de salsa", "Botellas de salsa"],
  "cup buckets": ["Cubeta de vasitos", "Cubetas de vasitos"],
  "cases of bought cups": ["Caja de vasitos comprados", "Cajas de vasitos comprados"],
  "buckets": ["Cubeta", "Cubetas"],
  "jars": ["Frasco", "Frascos"],
  "sticks": ["Barra", "Barras"],
  "cartons": ["Cartón", "Cartones"],
  "bottles": ["Botella", "Botellas"],
  "cans": ["Lata", "Latas"],
  "packs": ["Paquete", "Paquetes"],
  "opened": ["Abierto", "Abiertos"],
  "loose": ["Suelto", "Sueltos"],
  "rolls": ["Rollo", "Rollos"],
  "packages": ["Paquete", "Paquetes"],
  "pieces": ["Pieza", "Piezas"],
  "each": ["Pieza", "Piezas"],
  "units": ["Pieza", "Piezas"],
  "pounds": ["Libra", "Libras"],
  "lb": ["Libra", "Libras"],
  "lbs": ["Libra", "Libras"],
  "gallons": ["Galón", "Galones"],
  "tubs": ["Bote", "Botes"],
  "containers": ["Recipiente", "Recipientes"],
  "pans": ["Charola", "Charolas"],
  "pallets": ["Tarima", "Tarimas"],
  "crates": ["Reja", "Rejas"],
  "dozens": ["Docena", "Docenas"],
  "loaves": ["Pan", "Panes"],
  "tubes": ["Tubo", "Tubos"],
  "bins": ["Contenedor", "Contenedores"],
  "bundles": ["Atado", "Atados"],
  "stacks": ["Pila", "Pilas"],
}

/** Whether an amount takes the singular: one, and any part of one ("½ Case", "¾ Paquete"), in both languages. */
export const isOne = (n: number) => n > 0 && n <= 1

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
  if (k === "boxes" && siblings.some((s) => key(s) === "cases")) return isOne(n) ? "Cajita" : "Cajitas"
  return isOne(n) ? hit[0] : hit[1]
}

/** Lower case with the accents off, so "limon" finds "limón" and "COKE" finds "Coke". */
export function findKey(s: string): string {
  return s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim()
}

/** Whether two short strings are the same but for one slip: a letter wrong, missing or extra, or two neighbours swapped ("lehcuga"). */
function oneOff(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false
  let i = 0
  while (i < a.length && i < b.length && a[i] === b[i]) i++
  if (a.length === b.length) {
    const swapped = a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2)
    return swapped || a.slice(i + 1) === b.slice(i + 1)
  }
  return a.length > b.length ? a.slice(i + 1) === b.slice(i) : a.slice(i) === b.slice(i + 1)
}

/** Whether `q` is in `name` give or take one slip. Only from four letters up: shorter, and everything matches. */
function nearlyIn(name: string, q: string): boolean {
  if (q.length < 4) return false
  for (const len of [q.length, q.length - 1, q.length + 1]) {
    for (let at = 0; at + len <= name.length; at++) {
      if (oneOff(name.slice(at, at + len), q)) return true
    }
  }
  return false
}

/**
 * How well what was typed finds the item, in its English or Spanish name:
 * 2 when it is in the name as typed, 1 when it is one letter out ("coka"
 * finds Coke and Coca) or has two neighbouring letters swapped ("onoins"
 * finds Onions), 0 when it is not there.
 */
export function nameMatch(name: string, typed: string): 0 | 1 | 2 {
  const q = findKey(typed)
  if (!q) return 0
  const names = [findKey(name), findKey(countNameEs(name) ?? "")]
  if (names.some((n) => n.includes(q))) return 2
  return names.some((n) => nearlyIn(n, q)) ? 1 : 0
}

/** Whether what was typed is in the item's English or Spanish name, give or take one letter. */
export function nameMatches(name: string, typed: string): boolean {
  return nameMatch(name, typed) > 0
}

/** Every Spanish word in this file, for the test that reads all of them. */
export function everyWordEs(): string[] {
  return [...Object.values(ITEMS), ...Object.values(UNITS).flat(), "Cajita", "Cajitas"]
}
