/**
 * The JSON the ingredient, Ingredients and recipe pages' saved reads are
 * stored as (`ingredient-reads.ts`, `ingredients-reads.ts`, `recipe-reads.ts`).
 *
 * `cached` hands back JSON, which has no Date, NaN, Infinity or -0: a Date
 * comes back a string and the three numbers come back null (or 0). The
 * payloads here carry Dates (an invoice date, a price reading's day) and
 * float figures straight from the database and the costing walk, where a NaN
 * is rare but not impossible (`canonical-cost-batch.ts` tags them for the same
 * reason). So a payload is encoded before it is saved and decoded after, and
 * a hit is the same value the miss built:
 *
 *   Date               -> { $d: ISO string }   (an invalid Date -> { $d: null })
 *   NaN, ±Infinity, -0 -> { $n: "NaN" | "Infinity" | "-Infinity" | "-0" }
 *
 * Everything else is plain JSON already. An `undefined` property is dropped,
 * exactly as `JSON.stringify` drops it, and a Map or Set is refused: a caller
 * stores entries. Object keys keep their order.
 */

export type Saved = null | boolean | number | string | Saved[] | { [k: string]: Saved }

export function encodeSaved(value: unknown): Saved {
  if (value === null || value === undefined) return null
  if (value instanceof Date) {
    return { $d: Number.isNaN(value.getTime()) ? null : value.toISOString() }
  }
  if (typeof value === "number") {
    if (Number.isNaN(value)) return { $n: "NaN" }
    if (value === Infinity) return { $n: "Infinity" }
    if (value === -Infinity) return { $n: "-Infinity" }
    if (Object.is(value, -0)) return { $n: "-0" }
    return value
  }
  if (typeof value === "string" || typeof value === "boolean") return value
  if (Array.isArray(value)) return value.map(encodeSaved)
  if (value instanceof Map || value instanceof Set) {
    throw new Error("a saved payload holds entries, not a Map or Set")
  }
  if (typeof value === "object") {
    const out: { [k: string]: Saved } = {}
    for (const [k, v] of Object.entries(value)) {
      if (v === undefined) continue
      out[k] = encodeSaved(v)
    }
    return out
  }
  throw new Error(`cannot save a ${typeof value}`)
}

const NUMBERS: Record<string, number> = {
  NaN: NaN,
  Infinity: Infinity,
  "-Infinity": -Infinity,
  "-0": -0,
}

export function decodeSaved<T>(value: Saved): T {
  return decode(value) as T
}

function decode(value: Saved): unknown {
  if (value === null || typeof value !== "object") return value
  if (Array.isArray(value)) return value.map(decode)
  const keys = Object.keys(value)
  if (keys.length === 1 && keys[0] === "$d") {
    const iso = value.$d
    return new Date(typeof iso === "string" ? iso : NaN)
  }
  if (keys.length === 1 && keys[0] === "$n" && typeof value.$n === "string" && value.$n in NUMBERS) {
    return NUMBERS[value.$n]
  }
  const out: Record<string, unknown> = {}
  for (const k of keys) out[k] = decode(value[k])
  return out
}
