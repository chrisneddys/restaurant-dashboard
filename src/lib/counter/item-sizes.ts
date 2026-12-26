import { unitWord } from "@/components/count-flow/numbers"
import { countBoxes } from "@/lib/checks/count-view"
import { fmtQty, resolveLayers, type Layer, type LayerInput } from "@/lib/counter/count-layers"
import { singular } from "@/lib/counter/inventory-plain"

/**
 * An item's boxes while the owner is changing them on Items & sizes: "a case
 * is 6 sleeves, a sleeve is 160 slices". Pure. A size nobody has given is an
 * empty string here and stays unknown when saved; it is never filled in.
 */

/** What the words need to know about the item. */
export type SizedItem = { layers: Layer[]; unit: string; unitWord: string }

/** One box being changed. `from` is the saved box it began as, whose other settings it keeps; null for a new one. */
export type SizeRow = { key: number; from: number | null; label: string; qty: string; of: string }

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()
const isLoose = (label: string) => /^(?:loose|opened|open|partial)\b/i.test(label.trim())

/** Entered as it is, with nothing inside to give a size for: loose slices, an opened bag on the scale. */
export function isSingle(row: Pick<SizeRow, "label" | "qty" | "of">, item: SizedItem): boolean {
  if (Number(row.qty) !== 1 || row.qty.trim() === "") return false
  return isLoose(row.label) || (same(row.of, item.unit) && /^(each|ea|ct)$/i.test(item.unit.trim()))
}

export const needsSize = (item: { layers: ReadonlyArray<Layer> }) => item.layers.some((l) => l.unsized)

/**
 * The saved boxes as rows. A box saved in the smallest unit ("640 slices") is
 * said in the box inside it when that comes out whole ("4 packs"): the same
 * size, in the words of the shelf.
 */
export function rowsOf(item: SizedItem): SizeRow[] {
  return item.layers.map((l, i): SizeRow => {
    const row = { key: i, from: i, label: l.label, qty: l.unsized ? "" : String(l.qty), of: l.of || item.unit }
    if (l.unsized || item.layers.some((x) => same(x.label, l.of))) return row
    const inside = item.layers.slice(i + 1).find((x) => !x.unsized && x.per > 0 && !isLoose(x.label))
    const n = inside ? l.per / inside.per : 0
    const whole = Math.round(n)
    return inside && whole > 1 && Math.abs(n - whole) < 1e-6 ? { ...row, qty: String(whole), of: inside.label } : row
  })
}

/** The rows as they are saved. Part of one, and the word the app says it in, stay with the box they were on. */
export function layersOf(rows: ReadonlyArray<SizeRow>, item: SizedItem): LayerInput[] {
  return rows.map((r) => {
    const was = r.from === null ? undefined : item.layers[r.from]
    const base = { label: r.label.trim(), of: r.of, quarters: Boolean(was?.quarters) }
    return r.qty.trim() === "" ? { ...base, qty: 0, unsized: true } : { ...base, qty: Number(r.qty), ...(was?.say ? { say: true } : {}) }
  })
}

export const checkRows = (rows: ReadonlyArray<SizeRow>, item: SizedItem) => resolveLayers(layersOf(rows, item), item.unit)

const plain = (rows: ReadonlyArray<SizeRow>) => JSON.stringify(rows.map((r) => [r.from, r.label.trim(), r.qty.trim(), r.of]))
export const isChanged = (rows: ReadonlyArray<SizeRow>, item: SizedItem) => plain(rows) !== plain(rowsOf(item))

/** Names what is saved, so a change being made is dropped once the saved sizes are not the ones it began from. */
export const sizesKey = (item: { id: string } & SizedItem) => `${item.id}|${JSON.stringify(item.layers.map((l) => [l.label, l.qty, l.of, l.unsized === true]))}`

export const setQty = (rows: SizeRow[], i: number, qty: string): SizeRow[] => rows.map((r, j) => (j === i ? { ...r, qty } : r))

/** One more or one less. From nothing, more starts at one; it never goes below one. */
export function stepQty(rows: SizeRow[], i: number, by: 1 | -1): SizeRow[] {
  const now = Number(rows[i].qty)
  const next = rows[i].qty.trim() === "" || !Number.isFinite(now) ? 1 : Math.max(Math.min(now, 1), now + by)
  return setQty(rows, i, String(Math.round(next * 100) / 100))
}

/** A new name, followed by every box that said it holds this one. */
export const renameRow = (rows: SizeRow[], i: number, label: string): SizeRow[] =>
  rows.map((r, j) => (j === i ? { ...r, label } : j < i && same(r.of, rows[i].label) ? { ...r, of: label } : r))

/** Without one box. A bigger one that held it holds what was inside it instead, so it is still the same size. */
export function dropRow(rows: SizeRow[], i: number): SizeRow[] {
  const gone = rows[i]
  return rows.flatMap((r, j) => {
    if (j === i) return []
    if (j > i || !same(r.of, gone.label)) return [r]
    const n = Number(r.qty) * Number(gone.qty)
    const known = r.qty.trim() !== "" && gone.qty.trim() !== "" && Number.isFinite(n)
    return [{ ...r, qty: known ? String(Math.round(n * 1e4) / 1e4) : "", of: gone.of }]
  })
}

/** A bigger box on top, its size left for the owner to give. */
export function addRow(rows: SizeRow[], item: SizedItem): SizeRow[] {
  const taken = (l: string) => rows.some((r) => same(r.label, l))
  const label = ["Cases", "Boxes", "Pallets"].find((l) => !taken(l) && !taken(singular(l))) ?? ""
  return [{ key: Math.max(-1, ...rows.map((r) => r.key)) + 1, from: null, label, qty: "", of: rows[0]?.label ?? item.unit }, ...rows]
}

/** What a box can be said to hold: a smaller box on the list, or a unit. */
export const choicesFor = (rows: ReadonlyArray<SizeRow>, i: number, units: ReadonlyArray<string>) => [...rows.slice(i + 1).map((r) => r.label.trim()).filter(Boolean), ...units]

// ---------------------------------------------------------------- words

/** "Cases" for a box named "Case" or "Cases"; "Loose slices" for "Loose (each)". */
export function boxName(label: string, item: Pick<SizedItem, "unit" | "unitWord">): string {
  const said = label.trim().replace(/\s*\((.+)\)$/, (_, u: string) => ` ${same(u, item.unit) ? item.unitWord : u}`)
  return countBoxes([{ label: said, qty: 1, of: "", per: 1 }])[0].label
}

/** "case", "tray of patties", "loose slice": one of a box, in a sentence. */
export const oneBox = (label: string, item: Pick<SizedItem, "unit" | "unitWord">) => unitWord(boxName(label, item), 1).toLowerCase()

/** What is inside, for `n` of it: "sleeves", "1 slice", "lb". */
export function insideWord(of: string, n: number, rows: ReadonlyArray<Pick<SizeRow, "label">>, item: Pick<SizedItem, "unit" | "unitWord">): string {
  if (rows.some((r) => same(r.label, of))) return n === 1 ? oneBox(of, item) : boxName(of, item).toLowerCase()
  if (!same(of, item.unit)) return of
  return n === 1 ? singular(item.unitWord) : item.unitWord
}

/** The line under a box: "holds 6 sleeves, 960 slices in all". */
export function holdsWords(rows: ReadonlyArray<SizeRow>, i: number, item: SizedItem): string {
  const r = rows[i]
  if (isSingle(r, item)) return same(r.of, item.unit) && /^(each|ea|ct)$/i.test(item.unit.trim()) ? "Counted one by one" : `Entered in ${insideWord(r.of, 2, rows, item)}`
  if (r.qty.trim() === "") return "How much does it hold?"
  const n = Number(r.qty)
  const checked = checkRows(rows, item)
  const all = checked.ok ? checked.layers[i] : null
  const line = `holds ${fmtQty(n)} ${insideWord(r.of, n, rows, item)}`
  return all && !all.unsized && !same(r.of, item.unit) ? `${line}, ${fmtQty(all.per)} ${insideWord(item.unit, all.per, [], item)} in all` : line
}
