import type { Layer } from "@/lib/counter/count-layers"
import { plainName } from "@/lib/counter/plain-names"
import { convertQty } from "@/lib/inventory/usage-math"
import { canonicalizeUnit } from "@/lib/unit-conversion"
import { countDay, countWeekEnd } from "@/lib/inventory/count-week"
import { addDays } from "@/lib/checks/time"
import { clock, weekdayDay } from "@/lib/counter/when"

/**
 * Inventory made plain (owner-picked layout C, 2026-12-17): one store at a
 * time, every item on the list as had, sold, left and missing, in the thing a
 * person counts (buns, bottles, lb), tagged Missing a lot, Over-ordered, Adds
 * up or Can't tell yet. This file is the rules, pure: the figures come in from
 * the item flow (`counter/item-flow.ts`, "the one function that owns short")
 * and are only renamed, converted and judged here, never worked out again.
 *
 *  - Had     = on the shelf at the inventory before + came in (bills).
 *  - Sold    = sold through the recipes + measured trim: what selling used.
 *  - Left    = on the shelf at this inventory.
 *  - Missing = the flow's short. Nobody logs waste any more, so missing is the
 *              waste estimate. Below zero is "more on the shelf than
 *              expected" and reads as Adds up; the bar never draws it.
 *  - Moved   = carried to or from another store (2026-12-17), its own line in
 *              the sum, never folded into Had: Had stays start + bought. The
 *              flow's short already counts it (missing = had + moved in −
 *              moved out − sold − left), so every tag and dollar is after it.
 *
 * Any unknown input is Can't tell yet with the plain reason, never a guess.
 */

/**
 * Missing ÷ had above this is "Missing a lot". One number, on purpose: the
 * owner will move it as the weeks of inventories build up.
 */
export const MISSING_A_LOT_SHARE = 0.1

export type PlainStatus = "missing" | "over" | "ok" | "cant"

export const STATUS_WORDS: Record<PlainStatus, string> = {
  missing: "Missing a lot",
  over: "Over-ordered",
  ok: "Adds up",
  cant: "Can't tell yet",
}

/** Worst first: the order the list is read in. */
export const STATUS_ORDER: Record<PlainStatus, number> = { missing: 0, over: 1, cant: 2, ok: 3 }

/** The filter tiles, in the order they stand. */
export const STATUS_TILES: readonly PlainStatus[] = ["missing", "over", "ok", "cant"]

// ---------------------------------------------------------------------------
// The unit an item is shown in
// ---------------------------------------------------------------------------

/** The thing an item is shown in, and how many recipe units one of it is. */
export type DisplayUnit = {
  /** Plural: "buns", "bottles", "lb". */
  noun: string
  /** Singular: "bun", "bottle", "lb". */
  one: string
  /** Recipe units in one. */
  per: number
  /** Counted whole (buns): no decimals. Boxes and lb keep one. */
  whole: boolean
}

export type UnitPick = { ok: true; unit: DisplayUnit } | { ok: false; reason: string }

/** Recipe units that are already a whole thing a person picks up. */
const WHOLE_THINGS: Record<string, string> = {
  slice: "slices", slices: "slices", bun: "buns", buns: "buns", roll: "rolls", rolls: "rolls", patty: "patties", patties: "patties",
  egg: "eggs", eggs: "eggs", tortilla: "tortillas", tortillas: "tortillas", bottle: "bottles", bottles: "bottles",
  can: "cans", cans: "cans", bag: "bags", bags: "bags", packet: "packets", packets: "packets", box: "boxes", boxes: "boxes",
  case: "cases", cases: "cases", sleeve: "sleeves", sleeves: "sleeves", head: "heads", heads: "heads",
}

/** An item counted one by one ("each"), named by what one of it is. First match wins. */
const EACH_NOUNS: ReadonlyArray<readonly [RegExp, string]> = [
  // Before the bun rule: "can liner … black roll" is not a bun.
  [/can liner/i, "liners"],
  [/cup carrier/i, "carriers"],
  [/\bcont(?:ainer)? foam/i, "boxes"],
  [/cheese/i, "slices"],
  [/potato roll|\broll|\bbun|bread/i, "buns"],
  [/patty paper/i, "sheets"],
  [/\blids?\b/i, "lids"],
  [/\bcups?\b/i, "cups"],
  [/pepper/i, "peppers"],
  [/\bcoke\b|fanta|sprite|soda|water/i, "bottles"],
  [/\beggs?\b/i, "eggs"],
  [/\bfork/i, "forks"],
  [/\bstraws?\b/i, "straws"],
  [/\bbowls?\b/i, "bowls"],
  [/napkin/i, "napkins"],
  [/towel/i, "towels"],
]

/** "boxes" → "box", "bottles" → "bottle", "lb" → "lb". */
export function singular(noun: string): string {
  if (/(?:x|ch|sh|ss)es$/.test(noun)) return noun.slice(0, -2)
  if (/ies$/.test(noun)) return `${noun.slice(0, -3)}y`
  if (/[^s]s$/.test(noun)) return noun.slice(0, -1)
  return noun
}

/** The noun for an item counted one by one: from the map, else the last word of its plain name, else "pieces". */
export function eachNoun(rawName: string): string {
  const name = plainName(rawName)
  for (const [re, noun] of EACH_NOUNS) if (re.test(name) || re.test(rawName)) return noun
  const last = name.trim().split(/\s+/).at(-1)?.toLowerCase() ?? ""
  return /^[a-z]+s$/.test(last) ? last : "pieces"
}

const isLb = (unit: string) => canonicalizeUnit(unit) === "lb"
/** A loose or opened layer, or one named for its unit ("Loose (lb)", "Opened", "lb"): weighed or poured, not a box. */
const isLoose = (l: Layer) => /^(?:loose|opened|open|partial)\b/i.test(l.label.trim()) || canonicalizeUnit(l.label) !== null
/** "Bottles", "Cases (6)" → "bottles", "cases". */
const nounOfLabel = (label: string) => label.replace(/\(.*?\)/g, "").trim().toLowerCase()

/**
 * What the owner calls one of these (agreed 2026-12-22), whatever unit its
 * recipes use. First match wins. The size comes from the item's own list (the
 * smallest layer whose name ends in the noun); `size` is only for a pack that
 * is the same everywhere, and stands in when the list has no such layer.
 */
const OWNER_UNITS: ReadonlyArray<{ name: RegExp; noun: string; size?: readonly [number, string] }> = [
  { name: /\b(?:coke|coca.?cola|fanta|sprite)\b.*\bmex|\bmex\w*\b.*\b(?:coke|coca.?cola|fanta|sprite)\b/i, noun: "bottles", size: [500, "ml"] },
  { name: /^water\b|spring water|crystal geyser/i, noun: "bottles", size: [16.9, "oz"] },
  { name: /syrup.*\b(?:chocolate|strawberry)|\b(?:chocolate|strawberry)\b.*syrup/i, noun: "jugs", size: [1, "gal"] },
  { name: /^syrup\b/i, noun: "boxes", size: [5, "gal"] },
  { name: /ketchup packet/i, noun: "packets", size: [9, "g"] },
  { name: /mustard packet/i, noun: "packets", size: [5.5, "g"] },
  { name: /house sauce cup/i, noun: "cases" },
  { name: /house sauce/i, noun: "bags" },
  { name: /potato fry|french fr/i, noun: "bags" },
  // Agreed 2026-12-23: "everything in the dashboard should be shown naturally".
  { name: /american cheese/i, noun: "sleeves" },
  { name: /peppers whole yellow/i, noun: "jars" },
  { name: /shortening fry|fry(?:ing)? oil/i, noun: "cases" },
  { name: /\bbutter\b.*(?:solid|unsalted)/i, noun: "sticks", size: [1, "lb"] },
  { name: /paper patty|patty paper/i, noun: "boxes" },
  { name: /cup pet 20 ?oz|20 ?oz cup/i, noun: "cases" },
  { name: /\bbleach\b|degreaser|sanitizer|dish soap|soap dish/i, noun: "jugs", size: [1, "gal"] },
]

/** The agreed unit for this item, or null when there is none or its size isn't known. */
function ownerUnit(item: { name: string; recipeUnit: string; layers: ReadonlyArray<Layer> }): DisplayUnit | null {
  const rule = OWNER_UNITS.find((r) => r.name.test(item.name))
  if (!rule) return null
  const onList = item.layers
    .filter((l) => !l.unsized && l.per > 0 && singular(nounOfLabel(l.label).split(/\s+/).at(-1) ?? "") === singular(rule.noun) && (rule.noun === "cases" || !/^cases?\b/i.test(l.label.trim())))
    .sort((a, b) => a.per - b.per)[0]
  const per = onList?.per ?? (rule.size ? convertQty(rule.size[0], rule.size[1], item.recipeUnit) : null)
  if (per === null || !(per > 0)) return null
  return { noun: rule.noun, one: singular(rule.noun), per, whole: false }
}

/** The box the owner picked in Items & sizes ("Say it in: Sleeves"), or null when none is picked. */
function pickedUnit(layers: ReadonlyArray<Layer>): DisplayUnit | null {
  const l = layers.find((x) => x.say && !x.unsized && x.per > 0)
  if (!l) return null
  // "Cases of sauce bags" is a case; "Loose sauce bags" is a bag.
  const one = singular(nounOfLabel(l.label).split(/\s+of\s+/)[0].split(/\s+/).at(-1) || "pieces")
  return { noun: plural(one), one, per: l.per, whole: false }
}

/**
 * The unit an item is shown in. Never ml, oz, gal, l, leaf or chip:
 *  0. The box the owner picked in Items & sizes. That is the one place this is
 *     changed; the rules below only stand in until something is picked. Then an item the owner named a unit for (`OWNER_UNITS`) is shown in it: fries
 *     in bags though recipes weigh them, house sauce in bags not bottles.
 *  1. A whole thing a person counts (each, ea, ct, or a slice, a bun) is
 *     shown as that thing, plural: buns, slices, cups.
 *  2. A recipe unit of lb stays lb; so does an item weighed loose on a scale
 *     ("Loose (lb)" on its list), whatever its recipe unit.
 *  3. Otherwise the smallest box with a size on its list: Bottles of 500 ml
 *     is "bottles", Cartons of 64 oz is "cartons", Heads of 19 leaf is "heads".
 *  4. No such box: Can't tell yet, with the reason, never a guess.
 */
export function displayUnit(item: { name: string; recipeUnit: string; layers: ReadonlyArray<Layer> }): UnitPick {
  const unit = item.recipeUnit.trim()
  const key = unit.toLowerCase()
  const agreed = pickedUnit(item.layers) ?? ownerUnit(item)
  if (agreed) return { ok: true, unit: agreed }
  if (canonicalizeUnit(unit) === "each") {
    const noun = eachNoun(item.name)
    return { ok: true, unit: { noun, one: singular(noun), per: 1, whole: true } }
  }
  if (WHOLE_THINGS[key]) {
    const noun = WHOLE_THINGS[key]
    return { ok: true, unit: { noun, one: singular(noun), per: 1, whole: true } }
  }
  if (isLb(unit)) return { ok: true, unit: { noun: "lb", one: "lb", per: 1, whole: false } }
  const sized = item.layers.filter((l) => !l.unsized && l.per > 0)
  const weighed = sized.find((l) => isLoose(l) && isLb(l.of))
  if (weighed) {
    const per = convertQty(1, "lb", unit)
    if (per !== null && per > 0) return { ok: true, unit: { noun: "lb", one: "lb", per, whole: false } }
  }
  const boxes = sized.filter((l) => !isLoose(l) && nounOfLabel(l.label)).sort((a, b) => a.per - b.per)
  if (boxes.length > 0) {
    const one = singular(nounOfLabel(boxes[0].label))
    return { ok: true, unit: { noun: plural(one), one, per: boxes[0].per, whole: false } }
  }
  return {
    ok: false,
    reason: `It is only on the list in ${unit}, with no bottle, box or bag to show it in. Add how much one holds in Items & sizes and this line fills in.`,
  }
}

/** A figure in the item's own unit, rounded the way a person says it: whole for counted things, one decimal at most for boxes and lb. */
export function inUnit(qty: number, unit: DisplayUnit): number {
  const v = qty / unit.per
  return unit.whole ? Math.round(v) : Math.round(v * 10) / 10
}

/** "1,800 buns", "1 bun", "2.5 lb". */
export function qtyWords(n: number, unit: Pick<DisplayUnit, "noun" | "one">): string {
  return `${num(n)} ${Math.abs(n) === 1 ? unit.one : unit.noun}`
}

export function num(n: number): string {
  return n.toLocaleString("en-US", { maximumFractionDigits: 1 })
}

export const usdWords = (n: number) => `$${Math.round(Math.abs(n)).toLocaleString("en-US")}`

// ---------------------------------------------------------------------------
// One item's week
// ---------------------------------------------------------------------------

/** Whether a line was on an inventory, and whole. */
export type LineState = "entered" | "unsized" | "missing"

/** Why a flow figure is unknown, as the loader saw it. */
export type FlowWhy = {
  start: LineState
  end: LineState
  /** "none": no bill for it on file; "unreadable": a bill line will not convert. */
  bills: "ok" | "none" | "unreadable"
  unreadable: string[]
  /** "none": no recipe uses it; "unconverted": a recipe amount will not convert. */
  recipe: "ok" | "none" | "unconverted"
  /** The box typed with no size, when a line is "unsized". */
  unsizedBox: string | null
}

/** The item flow's figures, in recipe units, as `loadItemFlows` gives them. */
export type FlowFacts = {
  start: number | null
  cameIn: number | null
  end: number | null
  sold: number | null
  /** Measured trim, already worked out by the flow; 0 when not measured. */
  trim: number
  /** Thrown out and other logged losses (old log entries; nobody logs now). */
  logged: number
  short: number | null
  shortDollars: number | null
  rough: boolean
  /** Carried in from and out to other stores, recipe units. Left out: none. */
  movedIn?: number
  movedOut?: number
}

export type PlainFigures = {
  tag: PlainStatus
  /** Why it can't be told, in words. Null unless the tag is "cant". */
  reason: string | null
  /** In the item's unit. Null when not known. */
  start: number | null
  bought: number | null
  had: number | null
  sold: number | null
  left: number | null
  /** The short, never below zero. */
  missing: number | null
  /** Logged losses, when there were any. */
  logged: number
  /** More on the shelf than expected (a short below zero), as a positive amount. */
  extra: number | null
  /** The missing part's cost. Null without a price, or when nothing is missing. */
  dollars: number | null
  /** Rests on a bill not checked yet. */
  rough: boolean
  /** Came from other stores / moved to other stores, in the item's unit. 0 when none; null with no unit to show it in. */
  movedIn: number | null
  movedOut: number | null
}

/**
 * Missing a lot, Over-ordered or Adds up, from figures that are all known.
 * `had` is what the store had to use: start + bought, plus what came from
 * other stores, less what was moved to them.
 */
export function plainStatus(f: { had: number; sold: number; left: number; missing: number }): Exclude<PlainStatus, "cant"> {
  if (f.had > 0 && f.missing / f.had > MISSING_A_LOT_SHARE) return "missing"
  if (f.left > f.sold) return "over"
  return "ok"
}

/** The reason a figure is not known, in the owner's words. First gap wins. */
export function cantReason(why: FlowWhy): string {
  const box = why.unsizedBox ? why.unsizedBox.toLowerCase() : "a box"
  if (why.start === "unsized" || why.end === "unsized") {
    return `Entered in ${box}, and nobody has said how much one holds. Add the size once in Items & sizes and this line fills in.`
  }
  if (why.start === "missing") return "It was not on the inventory before this one, so there is nothing to start from."
  if (why.end === "missing") return "It was not on this inventory, so what is left is not known."
  if (why.bills === "unreadable") {
    const label = why.unreadable[0]
    return label ? `A bill line for it will not turn into its own unit ("${label}"), so what came in is not known.` : "A bill line for it will not turn into its own unit, so what came in is not known."
  }
  if (why.bills === "none") return "No bill for it in the last eight weeks, so what came in is not known."
  if (why.recipe === "none") return "No recipe uses it, so what sold is not known."
  if (why.recipe === "unconverted") return "A recipe amount for it will not turn into its own unit, so what sold is not known."
  return "Not every figure is in yet."
}

/** One item's week, in its own unit and judged. */
export function plainItem(flow: FlowFacts, why: FlowWhy, pick: UnitPick): PlainFigures {
  const { start, cameIn, end, sold, short } = flow
  const movedIn = flow.movedIn ?? 0
  const movedOut = flow.movedOut ?? 0
  const known = start !== null && cameIn !== null && end !== null && sold !== null && short !== null
  if (!pick.ok || !known) {
    const u = pick.ok ? pick.unit : null
    const show = (n: number | null) => (n === null || !u ? null : inUnit(n, u))
    return {
      tag: "cant",
      reason: pick.ok ? cantReason(why) : pick.reason,
      start: show(start),
      bought: show(cameIn),
      had: start !== null && cameIn !== null ? show(start + cameIn) : null,
      sold: sold !== null ? show(sold + flow.trim) : null,
      left: show(end),
      missing: null,
      logged: u ? inUnit(flow.logged, u) : 0,
      extra: null,
      dollars: null,
      rough: flow.rough,
      movedIn: show(movedIn),
      movedOut: show(movedOut),
    }
  }
  const u = pick.unit
  const had = inUnit(start + cameIn, u)
  const used = inUnit(sold + flow.trim, u)
  const left = inUnit(end, u)
  const missing = Math.max(0, inUnit(short, u))
  const extra = short < 0 ? inUnit(-short, u) : null
  return {
    tag: plainStatus({ had: inUnit(start + cameIn + movedIn - movedOut, u), sold: used, left, missing }),
    reason: null,
    start: inUnit(start, u),
    bought: inUnit(cameIn, u),
    had,
    sold: used,
    left,
    missing,
    logged: inUnit(flow.logged, u),
    extra: extra !== null && extra > 0 ? extra : null,
    dollars: flow.shortDollars !== null && flow.shortDollars > 0 ? flow.shortDollars : null,
    rough: flow.rough,
    movedIn: inUnit(movedIn, u),
    movedOut: inUnit(movedOut, u),
  }
}

/**
 * The bar's shares, in the order of the sum: sold, logged, moved to another
 * store, left on the shelf, missing, each 0–1 of the whole. Moved out is its
 * own part, so a store that sent stock away does not draw as mostly sold.
 */
export function barShares(
  f: Pick<PlainFigures, "sold" | "left" | "missing" | "logged"> & Partial<Pick<PlainFigures, "movedOut">>,
): { sold: number; logged: number; moved: number; left: number; missing: number } | null {
  if (f.sold === null || f.left === null || f.missing === null) return null
  const moved = f.movedOut ?? 0
  const total = f.sold + f.logged + moved + f.left + f.missing
  if (!(total > 0)) return null
  return { sold: f.sold / total, logged: f.logged / total, moved: moved / total, left: f.left / total, missing: f.missing / total }
}

// ---------------------------------------------------------------------------
// A store's week
// ---------------------------------------------------------------------------

/**
 * A week's tally. Two dollar totals, named apart so they cannot be mixed up:
 * only `missingALotDollars` is ever printed beside "N are missing a lot", and
 * `allMissingDollars` only where every item's missing food is meant ("About
 * $X of food is missing"). `missingALotDollars` is null when no item missing
 * a lot has a price, which is always so when none is missing a lot, so "0
 * missing a lot · about $120" cannot be put together.
 */
export type Tally = Record<PlainStatus, number> & {
  /** Σ of the missing dollars of the priced items tagged Missing a lot. Null when there is none. */
  missingALotDollars: number | null
  /** Σ of the missing dollars of every priced item, whatever its tag. Null when none is priced. */
  allMissingDollars: number | null
}

export function tallyOf(items: ReadonlyArray<Pick<PlainFigures, "tag" | "dollars">>): Tally {
  const t: Tally = { missing: 0, over: 0, ok: 0, cant: 0, missingALotDollars: null, allMissingDollars: null }
  for (const i of items) {
    t[i.tag]++
    if (i.dollars === null) continue
    t.allMissingDollars = (t.allMissingDollars ?? 0) + i.dollars
    if (i.tag === "missing") t.missingALotDollars = (t.missingALotDollars ?? 0) + i.dollars
  }
  return t
}

/**
 * A week's missing dollars for a headline. `allMissingDollars` is null both
 * when no item has a price and when no priced item went missing, so null alone
 * cannot be printed as "no price yet": a week where nothing is missing a lot
 * and something was worked out is $0. Null only when it really cannot be said.
 */
export function missingDollars(t: Tally): number | null {
  if (t.allMissingDollars !== null) return t.allMissingDollars
  return t.missing === 0 && t.ok + t.over > 0 ? 0 : null
}

/** "N missing a lot", with its dollars only when they are the missing-a-lot items' own: "2 missing a lot · about $297". */
export function missingALotWords(t: Pick<Tally, "missing" | "missingALotDollars">): string {
  const d = t.missing > 0 && t.missingALotDollars !== null && t.missingALotDollars >= 1 ? ` · about ${usdWords(t.missingALotDollars)}` : ""
  return `${t.missing} missing a lot${d}`
}

/** Worst first, then the biggest dollars, then by name. */
export function worstFirst<T extends { tag: PlainStatus; dollars: number | null; name: string }>(items: ReadonlyArray<T>): T[] {
  return [...items].sort(
    (a, b) => STATUS_ORDER[a.tag] - STATUS_ORDER[b.tag] || (b.dollars ?? 0) - (a.dollars ?? 0) || a.name.localeCompare(b.name),
  )
}

const are = (n: number, one: string, many: string) => (n === 1 ? one : many)

/**
 * The one sentence over a store's week: "Last week at Glendale, 14 items add
 * up, 2 are missing a lot (about $297 of food) and 1 looks over-ordered. The
 * week before, about $88 was missing."
 */
export function storeSentence(input: { store: string; latest: boolean; tally: Tally; before: Tally | null }): string {
  const { store, latest, tally: t, before } = input
  const lead = `${latest ? "Last week" : "That week"} at ${store}`
  const food = t.missing > 0 && t.missingALotDollars !== null && t.missingALotDollars >= 1 ? ` (about ${usdWords(t.missingALotDollars)} of food)` : ""
  const parts = [
    `${t.ok} ${are(t.ok, "item adds", "items add")} up`,
    `${t.missing} ${are(t.missing, "is", "are")} missing a lot${food}`,
    `${t.over} ${are(t.over, "looks", "look")} over-ordered`,
  ]
  const said = `${lead}, ${parts[0]}, ${parts[1]} and ${parts[2]}.`
  const cant = t.cant > 0 ? ` ${t.cant} can't be told yet.` : ""
  const was = before && before.allMissingDollars !== null ? ` The week before, about ${usdWords(before.allMissingDollars)} was missing.` : ""
  return `${said}${cant}${was}`
}

/** "▲ 219 more missing than the week before", "▼ 12 fewer missing than the week before", "same as the week before". */
export function deltaWords(now: number | null, was: number | null): { words: string; dir: "up" | "down" | "same" } | null {
  if (now === null || was === null) return null
  const d = Math.round((now - was) * 10) / 10
  if (d === 0) return { words: "same as the week before", dir: "same" }
  return { words: `${d > 0 ? "▲" : "▼"} ${num(Math.abs(d))} ${d > 0 ? "more" : "fewer"} missing than the week before`, dir: d > 0 ? "up" : "down" }
}

/** The sentence an open item leads with. */
export function itemWhy(f: PlainFigures, unit: Pick<DisplayUnit, "noun" | "one"> | null): string {
  if (f.tag === "cant" || !unit) return f.reason ?? STATUS_WORDS.cant
  if (f.tag === "missing" && f.missing !== null) {
    const cost = f.dollars !== null && f.dollars >= 1 ? ` About ${usdWords(f.dollars)}.` : ""
    return `${qtyWords(f.missing, unit)} ${f.missing === 1 ? "was" : "were"} bought and never sold or found on the shelf.${cost}`
  }
  if (f.tag === "over" && f.left !== null && f.sold !== null) {
    return `${qtyWords(f.left, unit)} still on the shelf, more than the ${num(f.sold)} sold all week.`
  }
  if (f.extra !== null) return `${qtyWords(f.extra, unit)} more on the shelf than expected: more came in than the bills say, or less was used.`
  return "Almost everything bought was sold or is still on the shelf."
}

// ---------------------------------------------------------------------------
// Weeks, and who took each inventory
// ---------------------------------------------------------------------------

const dayMonth = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short", day: "numeric" })
const dayOnly = (day: string) => dayMonth.format(new Date(`${day}T12:00:00Z`))

/** "Dec 7 to Dec 13": the days after the inventory before, up to this one's (the 4 am turnover). */
export function weekLabel(fromAt: Date | string, toAt: Date | string): string {
  const first = addDays(countDay(new Date(fromAt)), 1)
  const last = countDay(new Date(toAt))
  return first >= last ? dayOnly(last) : `${dayOnly(first)} to ${dayOnly(last)}`
}

/** The day a week closed by an inventory at `toAt` ends, as `weekLabel` prints it: "Dec 14", for "Week ending Dec 14". */
export function weekEndLabel(toAt: Date | string): string {
  return dayOnly(countDay(new Date(toAt)))
}

/** "Dec 7 to Dec 13" for a Monday-to-Sunday inventory week starting `weekStart`. */
export function calendarWeekLabel(weekStart: Date | string): string {
  const first = countDay(new Date(weekStart))
  return `${dayOnly(first)} to ${dayOnly(addDays(first, 6))}`
}

/** Done (really: `doneAt`, the last item saved) after the end of the inventory week it is filed in. */
export function isLate(countedAt: Date | string, doneAt: Date | string | null): boolean {
  if (!doneAt) return false
  return new Date(doneAt).getTime() > countWeekEnd(new Date(countedAt)).getTime()
}

/** Longer than this from start to done is an inventory left open, not one that took that long. */
export const LEFT_OPEN_MINUTES = 3 * 60

/** Minutes from start to done, at least 1. Null without a finish, or over `LEFT_OPEN_MINUTES`. */
export function minutesTaken(startedAt: Date | string, doneAt: Date | string | null): number | null {
  if (!doneAt) return null
  const ms = new Date(doneAt).getTime() - new Date(startedAt).getTime()
  if (!(ms > 0)) return null
  const min = Math.max(1, Math.round(ms / 60_000))
  return min > LEFT_OPEN_MINUTES ? null : min
}

/**
 * Who took an inventory and when. `at` is its `countedAt`, which decides the
 * week it is filed in and slices the weeks; `doneAt` is when it was really
 * done (`doneAtOf`: the last item saved), and is the time every screen and
 * the email print. `late` and `minutes` are worked out from `doneAt`.
 */
export type WhoDid = { at: string; doneAt: string; by: string | null; minutes: number | null; late: boolean }

/** "Finished Sun 10:02 pm by Maria · took 34 min · finished late, filed to this week". The time is `doneAt`. */
export function whoWords(w: WhoDid, opts: { long?: boolean } = {}): string {
  const at = new Date(w.doneAt)
  const when = opts.long ? `${weekdayDay(at)}, ${clock(at)}` : `${weekdayDay(at).slice(0, 3)} ${clock(at)}`
  return [
    `Finished ${when}${w.by ? ` by ${w.by}` : ""}`,
    w.minutes !== null ? `took ${w.minutes} min` : null,
    w.late ? "finished late, filed to this week" : null,
  ].filter(Boolean).join(" · ")
}

/** Store colours, by the store's place in the account's name-ordered list: `--ct-store-1…3`, round again past three. */
export function storeAccent(index: number): string {
  return `var(--ct-store-${(((index % 3) + 3) % 3) + 1})`
}

/**
 * "2 cases + 2 bags + 2 loose buns": an inventory line as it was typed, box by
 * box, with the item's own unit for the loose part.
 */
export function typedWords(parts: ReadonlyArray<{ label: string; qty: number }>, unit: Pick<DisplayUnit, "noun" | "one"> | null): string {
  const said = parts
    .filter((p) => p.qty > 0)
    .map((p) => {
      const n = num(Math.round(p.qty * 100) / 100)
      const loose = /^(loose|opened|open)\s*\((.+)\)$/i.exec(p.label.trim())
      if (loose) {
        const what = canonicalizeUnit(loose[2]) === "each" && unit ? (p.qty === 1 ? unit.one : unit.noun) : loose[2].toLowerCase()
        return `${n} ${loose[1].toLowerCase()} ${what}`
      }
      const label = nounOfLabel(p.label)
      // "Loose" and "Opened" on their own say how it was found, not what it is.
      if (/^(loose|opened|open)$/.test(label)) return `${n} ${label}`
      // "Trays of patties": the trays are counted, the patties are not.
      const [, box, rest = ""] = /^(.+?)(\s+of\s.+)?$/.exec(label) ?? [null, label]
      return `${n} ${p.qty === 1 ? singular(box) : plural(singular(box))}${rest}`
    })
  return said.length ? said.join(" + ") : "none"
}

/** "box" → "boxes", "patty" → "patties", "bottle" → "bottles", "lb" → "lb". The other way round from `singular`. */
export function plural(one: string): string {
  if (canonicalizeUnit(one) !== null || one === "count") return one
  if (/(?:x|ch|sh|s)$/.test(one)) return `${one}es`
  if (/[^aeiou]y$/.test(one)) return `${one.slice(0, -1)}ies`
  return `${one}s`
}
