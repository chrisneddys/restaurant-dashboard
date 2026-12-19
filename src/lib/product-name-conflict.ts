// "Are these two names about different products?" — the veto every automatic
// invoice-line link passes through (the auto-match ladder and the Matcher).
//
// It never says two names ARE the same product; the ladder's vector score,
// the adjudicator and the Matcher's word overlap decide that. It only says
// "these cannot both be true of one product": a 9x6 container against a
// 9x9x3 one, a 20 oz cup against a 12 oz one, halal beef against plain beef,
// a foam box against a sugarcane one, diet syrup against regular.
//
// Every rule fires only when BOTH names commit to a value of the same kind,
// except the qualifiers (halal, diet, zero ...) which fire when one name
// carries one and the other does not. A name that simply leaves something
// out ("CAN LINER" against "can liner 40 x 46 black") never conflicts.
//
// Measured on the live shadow log 2026-12-19: of the ladder's picks that a
// person later confirmed or corrected (101 lines), every wrong pick but one
// is vetoed here (halal beef x7, a 9x6 container to a 9x9x3 one) and no
// confirmed-right pick is.

/** Two sizes this close are the same size billed two ways (11.5x6.5x20 against 12x7x22). */
const SIZE_TOLERANCE = 0.1

/** A number: a mixed number (3-1/8), a small fraction (1/2), a decimal, or a whole number. */
const NUM = String.raw`(\d+\s*-\s*\d{1,2}\s*\/\s*\d{1,2}(?!\d)|\d{1,2}\s*\/\s*\d{1,2}(?!\d)|\d+(?:\.\d+)?|\.\d+)`

function num(raw: string): number {
  const s = raw.replace(/\s/g, "")
  const mixed = s.match(/^(\d+)-(\d+)\/(\d+)$/)
  if (mixed) return Number(mixed[2]) ? Number(mixed[1]) + Number(mixed[2]) / Number(mixed[3]) : NaN
  if (s.includes("/")) {
    const [a, b] = s.split("/").map(Number)
    return b ? a / b : NaN
  }
  return Number(s)
}

function close(a: number, b: number): boolean {
  if (a === b) return true
  const hi = Math.max(Math.abs(a), Math.abs(b))
  return hi > 0 && Math.abs(a - b) / hi <= SIZE_TOLERANCE
}

/** A ratio like 73/27 (fat blend). Only two-digit pairs, so 1/2 lb is not one. */
function ratio(s: string): string | undefined {
  return s.match(/\b(\d{2})\s*\/\s*(\d{2})\b/)?.[0]?.replace(/\s/g, "")
}

/** Every "A x B (x C)" dimension in the name, as numbers. */
function dimensions(s: string): number[][] {
  const re = new RegExp(String.raw`(?<![\d.])${NUM}\s*["']?\s*x\s*${NUM}(?:\s*["']?\s*x\s*${NUM})?`, "gi")
  const out: number[][] = []
  for (const m of s.matchAll(re)) {
    const dims = [m[1], m[2], m[3]].filter((v): v is string => v !== undefined).map(num)
    if (dims.every((d) => Number.isFinite(d))) out.push(dims)
  }
  return out
}

function sameDimensions(a: number[], b: number[]): boolean {
  const n = Math.min(a.length, b.length)
  for (let i = 0; i < n; i++) if (!close(a[i], b[i])) return false
  return true
}

/** Units whose number says which product it is, not how many came. */
const SIZE_UNITS: Array<[string, RegExp]> = [
  ["oz", /oz|ounce/],
  ["lb", /lbs?|pound/],
  ["gal", /gal|gallon/],
  ["ml", /ml/],
  ["mil", /mil/],
  ["mm", /mm/],
  ["ply", /ply/],
  ["comp", /comp|compartment/],
]

/** unit -> the values the name states for it. */
function sizes(s: string): Map<string, number[]> {
  const out = new Map<string, number[]>()
  const re = new RegExp(String.raw`(?<![\d.\/])${NUM}\s*-?\s*([a-z]+)\b`, "gi")
  for (const m of s.matchAll(re)) {
    const word = m[2].toLowerCase()
    const unit = SIZE_UNITS.find(([, r]) => new RegExp(`^(?:${r.source})$`).test(word))?.[0]
    if (!unit) continue
    const v = num(m[1])
    if (!Number.isFinite(v)) continue
    out.set(unit, [...(out.get(unit) ?? []), v])
  }
  return out
}

/**
 * Words of one kind that cannot both be true of one product. A name may carry
 * several members ("white/red check", "paper container fiber"), so two names
 * conflict on a group only when both carry members and share none.
 */
const EXCLUSIVE: RegExp[][] = [
  // colour
  [/\bblack\b|\bblk\b/i, /\bclear\b|\bclr\b/i, /\bwhite\b|\bwht\b/i, /\bkraft\b|\bnatural\b|\bbrown\b/i],
  [/\bfrozen\b|\bfrz\b/i, /\bfresh\b/i],
  // what a container, cup or glove is made of
  [
    /\bfoam\b|\bstyro\w*|\beps\b/i,
    /\bbagasse\b|\bsugarcane\b|\bfiber\b|\bfibre\b|\bpulp\b|\bmolded\b/i,
    /\bplastic\b|\bplas\b|\bpp\b|\bpet\b|\brpet\b|\bps\b/i,
    /\bnitrile\b/i,
    /\bvinyl\b/i,
    /\blatex\b/i,
  ],
  // size words
  [/\bsmall\b|\bsm\b/i, /\bmedium\b|\bmed\b|\bmd\b/i, /\blarge\b|\blg\b|\blrg\b/i, /\bx-?large\b|\bxl\b/i],
]

/** Qualifiers that make a different product when only one name carries them. */
const QUALIFIERS: RegExp[] = [/\bhalal\b/i, /\bdiet\b/i, /\bzero\b/i, /\borganic\b/i, /\bdecaf\b/i]

export function namesConflict(a: string, b: string): boolean {
  const ra = ratio(a)
  const rb = ratio(b)
  if (ra && rb && ra !== rb) return true

  for (const group of EXCLUSIVE) {
    const inA = group.filter((w) => w.test(a))
    const inB = group.filter((w) => w.test(b))
    if (inA.length > 0 && inB.length > 0 && !inA.some((w) => inB.includes(w))) return true
  }

  for (const q of QUALIFIERS) if (q.test(a) !== q.test(b)) return true

  const da = dimensions(a)
  const db = dimensions(b)
  if (da.length > 0 && db.length > 0 && !da.some((x) => db.some((y) => sameDimensions(x, y)))) return true

  const sa = sizes(a)
  const sb = sizes(b)
  for (const [unit, va] of sa) {
    const vb = sb.get(unit)
    if (vb && !va.some((x) => vb.some((y) => close(x, y)))) return true
  }

  return false
}
