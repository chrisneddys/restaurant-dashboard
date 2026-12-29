// "Are these two names about different products?" — the veto every automatic
// invoice-line link passes through (the auto-match ladder and the Matcher).
//
// It never says two names ARE the same product; the ladder's vector score,
// the adjudicator and the Matcher's word overlap decide that. It only says
// "these cannot both be true of one product": a 9x6 container against a
// 9x9x3 one, a 20 oz cup against a 12 oz one, halal beef against plain beef,
// a foam box against a sugarcane one, a cup against a lid, diet syrup against
// regular.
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

/** Denominators a real fraction of a unit uses (1/2 lb, 3/4 oz, 1/8 in). */
const FRACTION_DENOMS = new Set([2, 3, 4, 8, 16])

/**
 * unit -> the size ranges the name states for it, as [low, high].
 *
 * "12-20oz" is one range (a lid that fits 12 to 20 oz cups). "6/5LB",
 * "4/10LB" and "24/12OZ" are the foodservice "count / size" case-pack
 * shorthand, so the size is the number after the slash; only 1/2, 3/4 and the
 * like are read as fractions.
 */
function sizes(s: string): Map<string, Array<[number, number]>> {
  const out = new Map<string, Array<[number, number]>>()
  const re = new RegExp(
    String.raw`(?<![\d.\/])(?:(\d+(?:\.\d+)?)\s*-\s*(?=\d+(?:\.\d+)?\s*[a-z]))?${NUM}\s*-?\s*([a-z]+)\b`,
    "gi",
  )
  for (const m of s.matchAll(re)) {
    const word = m[3].toLowerCase()
    const unit = SIZE_UNITS.find(([, r]) => new RegExp(`^(?:${r.source})$`).test(word))?.[0]
    if (!unit) continue
    const raw = m[2].replace(/\s/g, "")
    let v: number
    const slash = raw.match(/^(\d+)\/(\d+)$/)
    if (slash && !(Number(slash[1]) < Number(slash[2]) && FRACTION_DENOMS.has(Number(slash[2])))) {
      v = Number(slash[2])
    } else {
      v = num(raw)
    }
    if (!Number.isFinite(v)) continue
    const lo = m[1] !== undefined ? Number(m[1]) : v
    const range: [number, number] = lo <= v ? [lo, v] : [v, lo]
    out.set(unit, [...(out.get(unit) ?? []), range])
  }
  return out
}

/** Two size ranges that overlap, within the tolerance. */
function overlaps(a: [number, number], b: [number, number]): boolean {
  return close(a[0], b[1]) || close(a[1], b[0]) || (a[0] <= b[1] && b[0] <= a[1])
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

/**
 * What the thing itself is. A cup, its lid and its straw come from one vendor
 * line and share every other word ("erthpls", "clear", "plastic"), so words
 * alone pair them. Same rule as above: both names must say a kind, and share
 * none. Boxes, bowls and trays are left out: vendors use those words for one
 * another.
 */
const KINDS: RegExp[] = [
  /\blids?\b/i,
  /\bcups?\b/i,
  /\bstraws?\b/i,
  /\bforks?\b/i,
  /\bknife\b|\bknives\b/i,
  /\bspoons?\b/i,
  /\bnapkins?\b/i,
  /\btowels?\b/i,
  /\bgloves?\b/i,
  /\bcarriers?\b/i,
  /\bbags?\b|\bliners?\b/i,
]

/** Ketchup by the packet against ketchup by the dispenser pouch: only against each other. */
const PACKET = /\bpackets?\b/i
const VOL_PAK = /\bvol-?\s?pa(?:c?k|c)s?\b/i
/** Ketchup in a pouch or bag for a dispenser, whichever way round a bill words it. */
const DISPENSER_POUCH = /\bdispenser\s+(?:bags?|pouch(?:es)?)\b|\b(?:bags?|pouch(?:es)?)\s+dispensers?\b/i
const KETCHUP = /\b(?:ketchup|catsup)\b/i
/** What carries cups: its "cup" is what it holds. "Holder", "tray" and "carrier" are one thing. */
const CARRIES = /\bcarriers?\b|\bholders?\b|\btrays?\b/i

/** Words that name a kind but describe something else: a straw slot, a syrup box, a pack count, a paper hand towel sold as a napkin. */
const NOT_THE_KIND =
  /\bstraw[\s-]*slots?\b|\bslots?\s+for\s+straws?\b|\bbags?[\s-]+in[\s-]+(?:a[\s-]+)?box\b|\b\d+\s*(?:\/|per\s+)\s*bags?\b|\bguest\s+towels?\b|\bdispenser\s+(?:bags?|pouch\w*)\b/gi

/**
 * Ketchup for a dispenser is its own item, apart from a can and from packets,
 * so a link is refused when only one name says so. Ketchup only: other things
 * are sold for dispensers without being a different product.
 */
function onlyOneForDispenser(a: string, b: string): boolean {
  if (!KETCHUP.test(a) || !KETCHUP.test(b)) return false
  const forDispenser = (n: string) => VOL_PAK.test(n) || DISPENSER_POUCH.test(n)
  return forDispenser(a) !== forDispenser(b)
}

/** The two names are different kinds of thing (a cup and its lid), whatever else they share. */
export function differentKinds(a: string, b: string): boolean {
  if (lidAgainstVessel(a, b)) return true
  if (onlyOneForDispenser(a, b)) return true
  if ((PACKET.test(a) && VOL_PAK.test(b)) || (VOL_PAK.test(a) && PACKET.test(b))) return true
  const [ka, kb] = [a, b].map((n) => {
    const s = n.replace(LID_FEATURE, " ").replace(NOT_THE_KIND, " ")
    const kinds = KINDS.filter((k) => k.test(s))
    return CARRIES.test(s) ? kinds.filter((k) => !k.test("cup")) : kinds
  })
  return ka.length > 0 && kb.length > 0 && !ka.some((k) => kb.includes(k))
}

/** Qualifiers that make a different product when only one name carries them. */
const QUALIFIERS: RegExp[] = [/\bhalal\b/i, /\bdiet\b/i, /\bzero\b/i, /\borganic\b/i, /\bdecaf\b/i]

/** A box "with hinged lid" is a box; anything else that says "lid" is a lid. */
const LID_FEATURE = /\bhinged\s+lids?\b|\b(?:with|w\/|w)\s*lids?\b/gi
const LID = /\blids?\b/i
/** What a lid goes on. */
const VESSEL = /\b(?:cups?|bowls?|containers?|trays?)\b/i

/** A plastic carry-out bag with handles, as bills shorten it. */
const TSHIRT_BAG = /\bt-?\s?shirt\b|\btshrt\b/i
const BAG = /\bbags?\b/i
const PLASTIC = /\bplastic\b|\bplas\b|\bpoly\b|\bhdpe\b|\bldpe\b/i
/** A flat-bottom paper bag. "Grocery bag" with no other word is one. Bags only: "paper" is in the names of trays too. */
const paperBag = (n: string) => BAG.test(n) && /\bpaper\b|\bgrocery\b/i.test(n) && !PLASTIC.test(n) && !TSHIRT_BAG.test(n)
const plasticBag = (n: string) => TSHIRT_BAG.test(n) || (BAG.test(n) && PLASTIC.test(n) && !/\bpaper\b/i.test(n))

/** One is a lid and the other is the cup, bowl, container or tray it goes on. */
function lidAgainstVessel(a: string, b: string): boolean {
  const [x, y] = [a, b].map((n) => n.replace(LID_FEATURE, " "))
  if (LID.test(x) === LID.test(y)) return false
  return VESSEL.test(LID.test(x) ? y : x)
}

/**
 * Both names state an "A x B" size and share one. On its own this says
 * nothing (a 6x6 box and a 6x6 napkin share one too): it is a second signal
 * for a pair whose words already agree.
 */
export function sizesAgree(a: string, b: string): boolean {
  const db = dimensions(b)
  return dimensions(a).some((x) => db.some((y) => sameDimensions(x, y)))
}

export function namesConflict(a: string, b: string): boolean {
  if (differentKinds(a, b)) return true
  if ((paperBag(a) && plasticBag(b)) || (plasticBag(a) && paperBag(b))) return true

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
    if (vb && !va.some((x) => vb.some((y) => overlaps(x, y)))) return true
  }

  return false
}
