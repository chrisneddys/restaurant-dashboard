import { productNameKey } from "@/lib/ingredient-matching"
import { buildGroupKey } from "@/lib/ingredient-auto-match-core"
import { THRESHOLDS } from "@/lib/ingredient-match-scoring"
import { isFeeRow, isNonIngredientRow } from "@/lib/invoice-charges"
import { getLineItemBaseQty, type IngredientConversion } from "@/lib/invoice-line-shape"
import { canonicalizeUnit } from "@/lib/unit-conversion"
import { normalizeVendorName, vendorMatchKey } from "@/lib/vendor-normalize"
import { median } from "@/lib/counter/median"
import { ingredientPhoto } from "@/lib/counter/ingredient-photos"
import { priceMoveOf, pricedReadingOf, type PricedReading } from "@/lib/counter/price-move"
import { money } from "@/lib/counter/format"
import { plainName } from "@/lib/counter/plain-names"
import { perUnitText } from "@/lib/counter/matcher-format"
import { derivePackShapePrior, samePackShape, type PackShapePrior } from "@/lib/invoice-pack-prior"
import { sizesAgree } from "@/lib/product-name-conflict"

/**
 * THE MATCHER: which of the owner's items an unlinked invoice line looks like,
 * and whether linking it would be safe.
 *
 * Pure. The adapter (`adapters/matcher.ts`) loads the rows; everything that
 * decides what the page proposes is here, so it is tested without a database.
 *
 * Nothing in this module links anything. It PROPOSES; the owner clicks, and
 * the click goes through `confirmSkuMatch`, the same write the Ingredients
 * review inbox makes.
 *
 * ## What it reuses, so a figure here is the figure elsewhere
 *
 *   - Price per unit: `pricedReadingOf` from `price-move.ts`, which is
 *     `deriveCostFromLineItem` (the booked-cost derivation) with the item's
 *     own learned conversion. A candidate line's per-unit price is therefore
 *     the price the cost layer would book if it were linked.
 *   - The item's usual price: `priceMoveOf(...).baseline`, the trailing
 *     120-day median the Ingredients, Prices and COGS pages all print, with
 *     a plain median of its readings when it has too few for a move.
 *   - Name keys: `productNameKey` (the matcher's own normaliser) and
 *     `buildGroupKey`, so a line group here has the key the auto-match ladder
 *     wrote its suggestion under.
 *   - The ladder's own similarity: its SUGGESTED decisions (vector and LLM
 *     rungs, rows it declined to apply) count as evidence for an item.
 *   - Fees: `isFeeRow` / `isNonIngredientRow` from `invoice-charges.ts`.
 */

/**
 * THE OWNER-FACING PROPOSED RULE: a look-alike line whose price per unit is
 * more than 40% away from the item's usual price is HELD, not offered as a
 * one-click link. A gap that size is far more often a pack size read wrong
 * (a case of 1,000 read as 100) than a real price, and linking it would move
 * every recipe's food cost by that much. Proposed to the owner with the
 * Matcher shelf mock (2026-12-14); change it here and nowhere else.
 */
export const HELD_PCT = 0.4

/** How far back unlinked lines are read, in days: the price history's own window. */
export const CANDIDATE_DAYS = 120

/**
 * The name agreement a look-alike needs before it is proposed at all, 0..1.
 * Conservative on purpose: a missed proposal costs the owner a trip to the
 * review inbox; a wrong one, if clicked, costs food cost.
 */
export const MATCH_MIN = 0.6
/** How far ahead of the next-best item the best one must be. */
export const MATCH_MARGIN = 0.1
/**
 * Added to an item's name score when the auto-match ladder's own suggestion
 * for this line group names the same item (and cleared the ladder's FLOOR).
 * Not enough on its own: the words still have to agree at 0.4.
 */
export const SUGGESTION_BONUS = 0.2
/** Added when both names state the same "A x B" size, on the same terms as the suggestion's. */
const SIZE_BONUS = 0.2
/**
 * The ladder's model-read suggestions (layer `suggest-llm`) are trusted
 * further than its nearest-vector ones. Measured on this account's unlinked
 * lines 2026-12-14: words alone proposed 10 of the 35 biggest groups and
 * missed the cases the Matcher exists for (Kevidko nitrile gloves against the
 * Sysco gloves item scored 0.33, Vitco tomatoes 0.32), while the model-read
 * suggestions for those same groups were right and the vector ones were mixed
 * (white onions against mayonnaise). So a model-read suggestion that cleared
 * FLOOR is proposed when the names share at least this much, and is given
 * this score. It is still only a proposal: the price check and the owner's
 * click stand between it and a link.
 */
export const LLM_TEXT_MIN = 0.15
export const LLM_SCORE = 0.75

/** Months the deep dive's chart and spend bars cover, this month included. */
export const DIVE_MONTHS = 7

const DAY_MS = 86_400_000

/* -- input rows -------------------------------------------------------- */

export interface MatcherLine {
  id: string
  canonicalIngredientId: string | null
  sku: string | null
  productName: string
  quantity: number
  unit: string | null
  packSize: number | null
  unitSize: number | null
  unitSizeUom: string | null
  unitPrice: number
  extendedPrice: number
  matchSource?: string | null
  matchedAt?: Date | null
  invoice: { invoiceDate: Date | null; vendorName: string; storeId: string | null }
}

export interface MatcherItem {
  id: string
  name: string
  category: string | null
  recipeUnit: string | null
  /** The learned conversion booked costs apply (the item's first SKU match). */
  conversion?: IngredientConversion
}

/** The auto-match ladder's declined-but-plausible pick for one line group. */
export interface MatcherSuggestion {
  groupKey: string
  /** The vendor code it was made for; two codes can share one wording, and so one key. */
  sku?: string | null
  canonicalIngredientId: string
  score: number
  /** The ladder layer that wrote it: `suggest-llm` or `suggest-vector`. */
  layer?: string
}

/* -- names ------------------------------------------------------------- */

/** Words that say how something is packed, not what it is. */
const PACK_WORDS = new Set([
  "cs", "case", "cases", "ct", "count", "pk", "pack", "pkg", "bx", "box", "boxes", "bg", "bag", "ea", "each",
  "lb", "lbs", "oz", "fl", "gal", "gallon", "qt", "pt", "ml", "kg", "gr", "gm", "mil", "dz", "doz",
  "inch", "in", "x", "and", "with", "the", "of", "for", "per", "rtu", "bulk", "fresh", "premium",
])

/** Two words for one material. `namesConflict` already treats them as one. */
const SAME_WORD: Record<string, string> = { sugarcane: "bagasse" }

function stem(word: string): string {
  if (word.length > 4 && word.endsWith("ies")) return `${word.slice(0, -3)}y`
  if (word.length > 4 && word.endsWith("oes")) return word.slice(0, -2)
  if (word.length > 3 && word.endsWith("s") && !word.endsWith("ss")) return word.slice(0, -1)
  return word
}

/** The words of a name that say what the thing is: no sizes, no pack words. */
export function nameTokens(name: string): Set<string> {
  const out = new Set<string>()
  for (const w of productNameKey(name).split(" ")) {
    if (w.length < 2 || /\d/.test(w) || PACK_WORDS.has(w)) continue
    out.add(SAME_WORD[w] ?? stem(w))
  }
  return out
}

/** Rarer words count for more: "liner" says more than "black". */
export function wordWeights(docs: Iterable<Set<string>>): Map<string, number> {
  const df = new Map<string, number>()
  let n = 0
  for (const d of docs) {
    n++
    for (const t of d) df.set(t, (df.get(t) ?? 0) + 1)
  }
  const out = new Map<string, number>()
  for (const [t, c] of df) out.set(t, Math.log(1 + n / c))
  return out
}

/**
 * How alike two names are, 0..1: the mean of the weighted share of the
 * shorter name the longer one covers, and the weighted Jaccard of the two.
 * The first lets "Heinz ketchup packets" find "Ketchup packets"; the second
 * keeps one shared word from carrying a long name.
 */
export function nameScore(a: Set<string>, b: Set<string>, weights: Map<string, number>): number {
  if (a.size === 0 || b.size === 0) return 0
  const w = (t: string) => weights.get(t) ?? 1
  let shared = 0
  let wa = 0
  let wb = 0
  for (const t of a) {
    wa += w(t)
    if (b.has(t)) shared += w(t)
  }
  for (const t of b) wb += w(t)
  if (shared === 0) return 0
  const overlap = shared / Math.min(wa, wb)
  const jaccard = shared / (wa + wb - shared)
  return (overlap + jaccard) / 2
}

/* -- prices ------------------------------------------------------------ */

/**
 * The unit an item is priced per here: its recipe unit when it has one,
 * otherwise the unit most of its own invoice lines come down to.
 */
export function itemUnit(item: MatcherItem, lines: MatcherLine[]): string | null {
  if (item.recipeUnit) return item.recipeUnit
  const tally = new Map<string, number>()
  for (const l of lines) {
    const base = getLineItemBaseQty(l)
    if (!base) continue
    const u = canonicalizeUnit(base.baseUom) ?? base.baseUom.trim().toLowerCase()
    if (u) tally.set(u, (tally.get(u) ?? 0) + 1)
  }
  return [...tally.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null
}

type LineReading = PricedReading & { vendor: string; lineId: string }

/** Priced readings for these lines, oldest first, purchases only. */
export function readingsOf(lines: MatcherLine[], unit: string | null, conversion?: IngredientConversion): LineReading[] {
  if (!unit) return []
  const out: LineReading[] = []
  for (const l of lines) {
    const r = pricedReadingOf(l, unit, conversion)
    if (r && r.qty > 0) out.push({ ...r, vendor: normalizeVendorName(l.invoice.vendorName), lineId: l.id })
  }
  return out.sort((a, b) => a.at.getTime() - b.at.getTime())
}

/** The item's usual price per unit: the 120-day median every price page prints. */
export function usualPrice(readings: PricedReading[], volumeSince: Date): number | null {
  const move = priceMoveOf(readings, volumeSince)
  if (move) return move.baseline
  return median(readings.map((r) => r.cost))
}

/** "3.8¢", "52¢", "$4.60": a price per unit the way a buyer says it. */
export { perUnitText }

/** "an each" reads badly; "each". "lb" stays "lb", as every other page says it. */
export function unitWords(unit: string | null): string {
  if (!unit) return "a unit"
  const u = canonicalizeUnit(unit) ?? unit.toLowerCase()
  const words: Record<string, string> = {
    lb: "a lb", oz: "an ounce", gal: "a gallon", "fl oz": "a fluid ounce", g: "a gram", kg: "a kilo",
    each: "each", ea: "each", ct: "each", dz: "a dozen", l: "a litre", ml: "a millilitre", qt: "a quart",
    pt: "a pint", cup: "a cup", cs: "a case", case: "a case",
  }
  return words[u] ?? `a ${u}`
}

/* -- line groups ------------------------------------------------------- */

export interface LineGroup {
  /** (vendor key, sku) or (vendor key, name key). */
  key: string
  /** Display vendor, normalised. */
  vendor: string
  sku: string | null
  /** The spelling with the most lines. */
  name: string
  /**
   * Every spelling, `name` first. A vendor code is one product however a bill
   * words it: KEVIDKO 03555 prints "6X6X3" on one bill in seven, and that one
   * bill says the size for all of them.
   */
  spellings: string[]
  lines: MatcherLine[]
  spend: number
  /** The ladder's key for this group's spelling, to find its suggestion. */
  ladderKeys: string[]
  /**
   * Set on a new product only: the best name agreement it reached with any
   * item (0 when nothing shares a word). The automatic run creates an item
   * only when this is low, so "close but not sure" never becomes a duplicate.
   */
  bestScore?: number
}

/** True for a delivery fee, fuel surcharge, deposit or tax line. */
export function isFeeLine(l: { productName: string; sku: string | null }): boolean {
  return isFeeRow(l) || isNonIngredientRow(l.productName) || /\bdeposit\b/i.test(l.productName)
}

/** Unlinked lines grouped the way one link would clear them. Fees are split off. */
export function groupUnlinked(lines: MatcherLine[]): { groups: LineGroup[]; fees: MatcherLine[] } {
  const fees: MatcherLine[] = []
  const byKey = new Map<string, LineGroup>()
  const names = new Map<string, Map<string, number>>()
  for (const l of lines) {
    if (l.canonicalIngredientId !== null) continue
    if (isFeeLine(l)) {
      fees.push(l)
      continue
    }
    const vk = vendorMatchKey(l.invoice.vendorName)
    const sku = l.sku?.trim() || null
    const key = sku ? `${vk}::sku::${sku.toUpperCase()}` : `${vk}::name::${productNameKey(l.productName)}`
    let g = byKey.get(key)
    if (!g) {
      g = { key, vendor: normalizeVendorName(l.invoice.vendorName), sku, name: l.productName, spellings: [], lines: [], spend: 0, ladderKeys: [] }
      byKey.set(key, g)
      names.set(key, new Map())
    }
    g.lines.push(l)
    g.spend += l.extendedPrice
    const tally = names.get(key)!
    tally.set(l.productName, (tally.get(l.productName) ?? 0) + 1)
    const ladder = buildGroupKey(normalizeVendorName(l.invoice.vendorName), l.productName)
    if (!g.ladderKeys.includes(ladder)) g.ladderKeys.push(ladder)
  }
  for (const g of byKey.values()) {
    g.spellings = [...names.get(g.key)!.entries()].sort((a, b) => b[1] - a[1] || b[0].length - a[0].length).map(([n]) => n)
    g.name = g.spellings[0]
  }
  return { groups: [...byKey.values()].sort((a, b) => b.spend - a.spend), fees }
}

/**
 * The line ids `confirmSkuMatch` needs to clear this group, and the lines it
 * cannot clear.
 *
 * With a part number, one line per exact part-number spelling: the confirm
 * backfills every unlinked line with that (vendor, part number) on the
 * account. Without one, it writes a name alias for the line's STORE and
 * backfills that store's lines with the exact same name, so it needs one line
 * per (store, exact name) and cannot take a line with no store at all.
 */
export function linkTargets(g: LineGroup): { lineIds: string[]; storeless: number } {
  const seen = new Map<string, string>()
  let storeless = 0
  for (const l of g.lines) {
    if (g.sku) {
      const k = l.sku ?? ""
      if (!seen.has(k)) seen.set(k, l.id)
      continue
    }
    // A code that is only spaces groups by name here, but `confirmSkuMatch`
    // tests the raw value and would take the code path, backfilling every
    // line from that vendor with the same blank code. Leave it for the inbox.
    if (!l.invoice.storeId || (l.sku !== null && l.sku !== "")) {
      storeless++
      continue
    }
    const k = `${l.invoice.storeId}\u0000${l.productName}`
    if (!seen.has(k)) seen.set(k, l.id)
  }
  return { lineIds: [...seen.values()], storeless }
}

/* -- proposing --------------------------------------------------------- */

export type CandidateStatus = "link" | "held" | "question"

export interface Candidate {
  group: LineGroup
  itemId: string
  /** Name agreement with the item, after the ladder's bonus, 0..1. */
  score: number
  /** The auto-match ladder's own suggestion named this item too. */
  suggested: boolean
  /** Name agreement by words alone, before any bonus, 0..1. */
  words: number
  /** Both names state the same "A x B" size: a second signal, like `suggested`. */
  sizeAgrees: boolean
  status: CandidateStatus
  /**
   * On a held or question look-alike: the lines that are safe to link by
   * themselves. The rest stay for a person, so the status does too.
   */
  safeLineIds: string[]
  /** Newest price per unit, in the item's unit. Null for a question. */
  price: number | null
  /** price ÷ usual − 1, a fraction. Null when either is missing. */
  diff: number | null
  /** The problem in plain words, for held and question. */
  problem: string | null
  readings: LineReading[]
  lineIds: string[]
  storeless: number
  lastAt: Date | null
}

export interface ItemPrices {
  unit: string | null
  usual: number | null
  readings: LineReading[]
}

export interface Proposals {
  candidates: Candidate[]
  /** Unlinked groups that look like none of the owner's items. */
  newProducts: LineGroup[]
  fees: MatcherLine[]
  prices: Map<string, ItemPrices>
}

/** Units that name a pack, not an amount: two vendors' cases are not the same thing. */
export const PACK_UNIT = /^(cs|case|scs|bx|box|pk|pack|pkg|bag|bg|roll|rl|ctn|carton|sleeve|slv|bundle|bdl)$/i

/** Held, question or link, from the prices alone. */
export function classifyCandidate(input: {
  readings: PricedReading[]
  usual: number | null
  unit: string | null
}): { status: CandidateStatus; price: number | null; diff: number | null; problem: string | null } {
  const { readings, usual, unit } = input
  if (!unit || readings.length === 0) {
    return {
      status: "question",
      price: null,
      diff: null,
      problem: `The line has no pack size or weight that turns it into a price ${unitWords(unit)}, so it can't be compared yet.`,
    }
  }
  const price = readings[readings.length - 1].cost
  const costs = readings.map((r) => r.cost)
  const lo = Math.min(...costs)
  const hi = Math.max(...costs)
  const diff = usual !== null && usual > 0 ? price / usual - 1 : null
  if (hi > lo * (1 + HELD_PCT)) {
    return {
      status: "held",
      price,
      diff,
      problem: `Its own invoices disagree: from ${perUnitText(lo)} to ${perUnitText(hi)} ${unitWords(unit)}, so the pack was probably read more than one way.`,
    }
  }
  if (diff !== null && Math.abs(diff) > HELD_PCT) {
    const times = price / (usual as number)
    const gap = times >= 2 || times <= 0.5 ? `${times >= 1 ? times.toFixed(1) : (1 / times).toFixed(1)}x ${times >= 1 ? "your usual price" : "cheaper than usual"}` : `${Math.round(Math.abs(diff) * 100)}% ${diff > 0 ? "more" : "less"} than usual`
    return {
      status: "held",
      price,
      diff,
      problem: `${perUnitText(price)} ${unitWords(unit)} is ${gap} (${perUnitText(usual)}). That is more than the ${Math.round(HELD_PCT * 100)}% limit, which usually means the pack size was read wrong.`,
    }
  }
  return { status: "link", price, diff, problem: null }
}

const packTotal = (l: { packSize: number | null; unitSize: number | null }): number | null =>
  l.packSize && l.unitSize ? Math.round(l.packSize * l.unitSize * 1e6) / 1e6 : null

/** False only when the line states a pack and it is not the usual one. */
function packAgrees(l: MatcherLine, prior: PackShapePrior): boolean {
  const total = packTotal(l)
  return total === null || total === packTotal(prior)
}

/** The pack most of these lines state, by the rule that repairs new bills at sync. */
function usualPack(lines: MatcherLine[]): PackShapePrior | null {
  const prior = derivePackShapePrior(lines.map((l) => ({ ...l, vendorName: l.invoice.vendorName, category: null })))
  // Two bills speak only for a case at their own price; here a pack has to stand by itself.
  return prior?.onlyAtPrices ? null : prior
}

/**
 * The lines of a held group that were read right. One bill in three saying a
 * case of syrup is 15 gallons used to hold the other two. A line is right when
 * its price is within the limit of the item's usual AND its pack is the one
 * this vendor code usually comes in; both, because 720 cups at the price of
 * 1,260 can still land inside the limit.
 *
 * None unless most priced lines are right: when most are off, the item's
 * can't be checked, so it stays too. None either when the ones that look right
 * still disagree with each other and no usual pack says which to believe.
 * can't be checked, so it stays too.
 */
function rightlyReadLines(
  lines: MatcherLine[],
  readings: LineReading[],
  usual: number | null,
  prior: PackShapePrior | null,
): string[] {
  if (usual === null || usual <= 0) return []
  const byId = new Map(lines.map((l) => [l.id, l]))
  const right = readings.filter(
    (r) => Math.abs(r.cost / usual - 1) <= HELD_PCT && (!prior || packAgrees(byId.get(r.lineId)!, prior)),
  )
  if (right.length * 2 <= readings.length) return []
  const costs = right.map((r) => r.cost)
  if (!prior && Math.max(...costs) > Math.min(...costs) * (1 + HELD_PCT)) return []
  return right.map((r) => r.lineId)
}

/**
 * For every unlinked line group, the owner's item it looks like, if any one
 * clears the bar, and what linking it would do to the price.
 *
 * `conflict(lineName, itemName)` vetoes a pair whose names disagree about
 * something that is not spelling (black against clear, 73/27 against 75/25,
 * 9x6 against 9x9x3): `namesConflict`, the same veto the auto-match ladder uses.
 */
export function proposeMatches(input: {
  items: MatcherItem[]
  /** Linked lines in the window, every item. */
  linked: MatcherLine[]
  /** Unlinked lines in the window. */
  unlinked: MatcherLine[]
  suggestions: MatcherSuggestion[]
  volumeSince: Date
  conflict?: (lineName: string, itemName: string) => boolean
}): Proposals {
  const { items, linked, unlinked, suggestions, volumeSince } = input
  const conflict = input.conflict ?? (() => false)

  const linesByItem = new Map<string, MatcherLine[]>()
  for (const l of linked) {
    if (!l.canonicalIngredientId) continue
    const b = linesByItem.get(l.canonicalIngredientId) ?? []
    b.push(l)
    linesByItem.set(l.canonicalIngredientId, b)
  }

  const prices = new Map<string, ItemPrices>()
  for (const item of items) {
    const lines = linesByItem.get(item.id) ?? []
    const unit = itemUnit(item, lines)
    const readings = readingsOf(lines, unit, item.conversion)
    prices.set(item.id, { unit, usual: usualPrice(readings, volumeSince), readings })
  }

  // Each item is known by its own name and by the spellings its vendors bill it under.
  const spellings = new Map<string, Set<string>[]>()
  for (const item of items) {
    if (isNonIngredientRow(item.name)) continue
    const tally = new Map<string, number>()
    for (const l of linesByItem.get(item.id) ?? []) tally.set(l.productName, (tally.get(l.productName) ?? 0) + 1)
    const names = [item.name, ...[...tally.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([n]) => n)]
    spellings.set(item.id, names.map(nameTokens).filter((s) => s.size > 0))
  }

  const { groups, fees } = groupUnlinked(unlinked)
  const weights = wordWeights([...[...spellings.values()].flat(), ...groups.map((g) => nameTokens(g.name))])
  const suggestionsByKey = new Map<string, MatcherSuggestion[]>()
  for (const s of suggestions) {
    if (s.score >= THRESHOLDS.FLOOR) suggestionsByKey.set(s.groupKey, [...(suggestionsByKey.get(s.groupKey) ?? []), s])
  }
  const sameCode = (s: MatcherSuggestion, sku: string | null) =>
    !s.sku?.trim() || !sku || s.sku.trim().toUpperCase() === sku.toUpperCase()
  const itemById = new Map(items.map((i) => [i.id, i]))

  // Every line of a vendor code, linked or not: what its pack usually is.
  const codeKey = (l: MatcherLine) => `${vendorMatchKey(l.invoice.vendorName)}::sku::${l.sku?.trim().toUpperCase()}`
  const linesByCode = new Map<string, MatcherLine[]>()
  for (const l of [...linked, ...unlinked]) {
    if (!l.sku?.trim()) continue
    const k = codeKey(l)
    linesByCode.set(k, [...(linesByCode.get(k) ?? []), l])
  }
  // How much one case holds, for an item counted by the case: from what it was
  // bought as before, or else from the first (biggest) code linked this run.
  const caseHolds = new Map<string, PackShapePrior>()

  const vendorsByName = new Map<string, Set<string>>()
  for (const l of unlinked) {
    const set = vendorsByName.get(l.productName) ?? new Set<string>()
    set.add(vendorMatchKey(l.invoice.vendorName))
    vendorsByName.set(l.productName, set)
  }

  const candidates: Candidate[] = []
  const newProducts: LineGroup[] = []
  for (const g of groups) {
    const docsOfGroup = g.spellings.map(nameTokens)
    const suggested = g.ladderKeys.flatMap((k) => suggestionsByKey.get(k) ?? []).find((s) => sameCode(s, g.sku))
    const scored: Array<{ id: string; score: number; words: number; suggested: boolean; sizeAgrees: boolean }> = []
    // The closest any item comes by words alone, a vetoed one included: a
    // 5x5 tomato is still a near relative of the 5x6 one, not a new product.
    let nearest = 0
    for (const [id, docs] of spellings) {
      const item = itemById.get(id)!
      const text = Math.max(0, ...docs.flatMap((d) => docsOfGroup.map((t) => nameScore(t, d, weights))))
      nearest = Math.max(nearest, text)
      if (g.spellings.some((n) => conflict(n, item.name))) continue
      if (text === 0) continue
      const hit = suggested?.canonicalIngredientId === id
      const sizeAgrees = g.spellings.some((n) => sizesAgree(n, item.name))
      const bonus = (hit && text >= MATCH_MIN - SUGGESTION_BONUS ? SUGGESTION_BONUS : 0) + (sizeAgrees && text >= MATCH_MIN - SIZE_BONUS ? SIZE_BONUS : 0)
      const boosted = Math.min(1, text + bonus)
      const modelRead = hit && suggested?.layer === "suggest-llm" && text >= LLM_TEXT_MIN
      scored.push({ id, score: modelRead ? Math.max(boosted, LLM_SCORE) : boosted, words: text, suggested: hit, sizeAgrees })
    }
    scored.sort((a, b) => b.score - a.score)
    const best = scored[0]
    const runnerUp = scored[1]?.score ?? 0
    if (!best || best.score < MATCH_MIN || best.score - runnerUp < MATCH_MARGIN) {
      newProducts.push({ ...g, bestScore: Math.max(nearest, best?.score ?? 0) })
      continue
    }
    const item = itemById.get(best.id)!
    const p = prices.get(item.id)!
    // A look-alike is priced on its own pack only, never through the item's
    // learned conversion: that conversion is one vendor code's "1 case = N",
    // and another vendor's case of a different count would read as cheaper or
    // dearer by exactly the difference in count. An item counted by the case
    // has the same problem with no conversion at all. Either way the honest
    // answer is a question, not a percentage.
    const packUnit = p.unit !== null && PACK_UNIT.test(p.unit)
    const readings = packUnit ? [] : readingsOf(g.lines, p.unit)
    let verdict = classifyCandidate({ readings, usual: p.usual, unit: p.unit })
    if (packUnit) {
      verdict = { ...verdict, problem: "Your item is priced by the case, and this vendor's case may hold a different amount, so the two prices can't be compared yet." }
    }
    // With no vendor code the link is remembered by product name for the
    // store, and the confirm links every line with that exact name there,
    // whichever vendor billed it. If another vendor bills the same name, one
    // click would link theirs too, so it needs the owner's explicit yes.
    if (!g.sku && verdict.status === "link" && g.lines.some((l) => (vendorsByName.get(l.productName)?.size ?? 0) > 1)) {
      verdict = { ...verdict, status: "question", problem: "Another vendor bills a product under this exact name. Linking by name would link that vendor's lines too." }
    }
    const prior = g.sku ? usualPack(linesByCode.get(g.key) ?? []) : null
    let safeLineIds: string[] = []
    if (packUnit) {
      // Counted by the case, so there is no price to check. The stated size
      // stands in for it, and only for bills whose case holds what the item's
      // case always has. A code with a settled pack sets that the first time.
      if (g.sku && best.sizeAgrees) {
        const own = linesByItem.get(item.id) ?? []
        const holds = caseHolds.get(item.id) ?? (own.length > 0 ? usualPack(own) : prior)
        // Its own past bills can say more than its name does ("9x9x3 1 comp").
        const unlike = own.some((o) => g.spellings.some((n) => conflict(n, o.productName)))
        if (holds && !unlike && (!prior || samePackShape(prior, holds))) {
          caseHolds.set(item.id, holds)
          safeLineIds = g.lines.filter((l) => samePackShape(l, holds)).map((l) => l.id)
        }
      }
    } else if (g.sku) {
      if (verdict.status === "link" && prior && g.lines.some((l) => !packAgrees(l, prior))) {
        verdict = { ...verdict, status: "held", problem: "Some of its bills state a different pack than this vendor code usually comes in, so the pack was probably read more than one way." }
      }
      // The model's guess alone is not enough here: with the price in doubt
      // too, the words have to agree on their own.
      if (verdict.status === "held" && best.words >= MATCH_MIN) safeLineIds = rightlyReadLines(g.lines, readings, p.usual, prior)
    }
    const targets = linkTargets(g)
    const dated = g.lines.map((l) => l.invoice.invoiceDate).filter((d): d is Date => d !== null)
    candidates.push({
      group: g,
      itemId: item.id,
      score: best.score,
      suggested: best.suggested,
      words: best.words,
      sizeAgrees: best.sizeAgrees,
      ...verdict,
      safeLineIds,
      readings,
      lineIds: targets.lineIds,
      storeless: targets.storeless,
      lastAt: dated.length ? new Date(Math.max(...dated.map((d) => d.getTime()))) : null,
    })
  }
  return { candidates, newProducts, fees, prices }
}

/* -- the shelf --------------------------------------------------------- */

export type TagKind = "linked" | CandidateStatus

export interface ShelfTag {
  key: string
  vendor: string
  kind: TagKind
  /** "IFS 52¢", "Kevidko, 36% less", "Kevidko held, 2.0x", "Vitco, a question". */
  text: string
}

export interface ShelfItem {
  id: string
  name: string
  initial: string
  photo: string | null
  /** decide: an unlinked look-alike waits; compare: bought from 2+ vendors. */
  kind: "decide" | "compare" | "other"
  tags: ShelfTag[]
  /** Lower-cased name and vendors, for the search box. */
  search: string
}

/** Product pictures drawn for the Matcher mock, by a word in the item's name. */
const SHELF_PICTURES: Array<[RegExp, string]> = [
  [/\bliner/i, "liner"],
  [/\bglove/i, "gloves"],
  [/\bsyrup\b/i, "syrup"],
  [/\btomato/i, "tomato"],
  [/\bonion/i, "onion"],
  [/\bketchup/i, "ketchup"],
  [/\bcup\b.*\b20\s*oz|\b20\s*oz\b.*\bcup\b/i, "cup-20oz"],
  [/\bcarrier|\bcup holder|\btray.*\bcup/i, "carrier"],
]

/**
 * A picture for an item: the ingredient photo the rest of the app shows when
 * there is one, else a Matcher picture by a word in its name, else null (the
 * tile shows the item's initial). Illustrations, not photos of the stock.
 */
export function matcherPhoto(name: string): string | null {
  const shot = ingredientPhoto(name)
  if (shot) return shot.thumb
  const hit = SHELF_PICTURES.find(([re]) => re.test(name))
  return hit ? `/matcher/${hit[1]}.webp` : null
}

function pctWords(diff: number | null): string {
  if (diff === null) return "no price of yours to compare"
  const p = Math.round(Math.abs(diff) * 100)
  if (p < 1) return "same price"
  return `${p}% ${diff < 0 ? "less" : "more"}`
}

export function candidateTagText(c: Pick<Candidate, "status" | "price" | "diff" | "group">, usual: number | null): string {
  const v = c.group.vendor
  if (c.status === "question") return `${v}, a question`
  if (c.status === "held") {
    const times = c.price !== null && usual ? c.price / usual : null
    return times !== null && (times >= 2 || times <= 0.5) ? `${v} held, ${(times >= 1 ? times : 1 / times).toFixed(1)}x` : `${v} held`
  }
  return `${v}, ${pctWords(c.diff)}`
}

/** Latest reading per vendor, newest last. */
export function latestByVendor<R extends { vendor: string; at: Date }>(readings: R[]): Map<string, R> {
  const out = new Map<string, R>()
  for (const r of readings) {
    const prev = out.get(r.vendor)
    if (!prev || prev.at.getTime() <= r.at.getTime()) out.set(r.vendor, r)
  }
  return out
}

/**
 * Every item, those with something to decide first, then those bought from
 * two or more vendors, then the rest; each group by money.
 */
export function buildShelf(items: MatcherItem[], p: Proposals, linked: MatcherLine[]): ShelfItem[] {
  const byItem = new Map<string, Candidate[]>()
  for (const c of p.candidates) byItem.set(c.itemId, [...(byItem.get(c.itemId) ?? []), c])
  const spend = new Map<string, number>()
  const vendorsOf = new Map<string, Set<string>>()
  for (const l of linked) {
    if (!l.canonicalIngredientId) continue
    spend.set(l.canonicalIngredientId, (spend.get(l.canonicalIngredientId) ?? 0) + l.extendedPrice)
    const s = vendorsOf.get(l.canonicalIngredientId) ?? new Set<string>()
    s.add(normalizeVendorName(l.invoice.vendorName))
    vendorsOf.set(l.canonicalIngredientId, s)
  }

  const rows = items
    .filter((i) => !isNonIngredientRow(i.name))
    .map((item) => {
      const prices = p.prices.get(item.id)
      const cands = (byItem.get(item.id) ?? []).sort((a, b) => b.group.spend - a.group.spend)
      const latest = latestByVendor(prices?.readings ?? [])
      const vendors = vendorsOf.get(item.id) ?? new Set<string>()
      const tags: ShelfTag[] = [
        ...[...vendors].map((v) => ({
          key: `l:${v}`,
          vendor: v,
          kind: "linked" as const,
          text: latest.get(v) ? `${v} ${perUnitText(latest.get(v)!.cost)}` : v,
        })),
        ...cands.map((c) => ({ key: `c:${c.group.key}`, vendor: c.group.vendor, kind: c.status, text: candidateTagText(c, prices?.usual ?? null) })),
      ]
      const name = plainName(item.name)
      const kind: ShelfItem["kind"] = cands.length > 0 ? "decide" : vendors.size >= 2 ? "compare" : "other"
      return {
        sortSpend: cands.length > 0 ? cands.reduce((t, c) => t + c.group.spend, 0) : (spend.get(item.id) ?? 0),
        row: {
          id: item.id,
          name,
          initial: name.trim().charAt(0).toUpperCase() || "?",
          photo: matcherPhoto(item.name),
          kind,
          tags,
          search: [name, item.name, ...vendors, ...cands.map((c) => c.group.vendor)].join(" ").toLowerCase(),
        } satisfies ShelfItem,
      }
    })
  const rank = { decide: 0, compare: 1, other: 2 }
  return rows.sort((a, b) => rank[a.row.kind] - rank[b.row.kind] || b.sortSpend - a.sortSpend).map((r) => r.row)
}

/* -- the deep dive ----------------------------------------------------- */

/** The last `n` calendar months ending in `day`'s month, as "2026-07". */
export function monthKeys(day: Date, n = DIVE_MONTHS): string[] {
  const out: string[] = []
  const y = day.getUTCFullYear()
  const m = day.getUTCMonth()
  for (let i = n - 1; i >= 0; i--) {
    const d = new Date(Date.UTC(y, m - i, 1))
    out.push(d.toISOString().slice(0, 7))
  }
  return out
}

export const monthLabel = (key: string) =>
  new Date(`${key}-01T00:00:00Z`).toLocaleDateString("en-US", { month: "short", timeZone: "UTC" })

export const dayLabel = (d: Date) =>
  d.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" })

export interface DiveSeries {
  name: string
  kind: TagKind
  /** Average price per unit each month, null where nothing was bought. */
  data: (number | null)[]
}

export interface DiveVendorRow {
  key: string
  vendor: string
  /** What the newest line said it was. */
  billedAs: string
  pack: string
  price: number | null
  priceText: string
  last: string
  lines: number
  spend: number
  kind: TagKind
  cheapest: boolean
  /** For candidates: what one click would send, and what stands in the way. */
  lineIds: string[]
  problem: string | null
  storeless: number
}

export interface DiveLogRow {
  key: string
  when: string
  vendor: string
  billedAs: string
  how: string
  lines: number
}

export interface DiveData {
  id: string
  name: string
  initial: string
  photo: string | null
  category: string | null
  unit: string | null
  unitWords: string
  now: { price: number; vendor: string; at: string } | null
  cheapest: { price: number; vendor: string; kind: TagKind } | null
  insight: string
  months: string[]
  series: DiveSeries[]
  vendors: DiveVendorRow[]
  spend: number[]
  spendTotal: number
  log: DiveLogRow[]
  /** Linked lines that carry no link date (linked when they arrived, before the log began). */
  unloggedLines: number
  uses: string[]
  onHand: Array<{ store: string; qty: number; at: string }>
}

const HOW: Record<string, string> = {
  sku: "by the vendor's item code",
  alias: "by the name on the line",
  name: "by a name seen before",
  manual: "by hand",
  "auto-exact": "automatically, exact name",
  "auto-vector": "automatically, by likeness",
  "auto-llm": "automatically, checked by the model",
  "auto-matcher": "automatically, by the Matcher",
  "auto-new": "automatically, as a new item",
}

function packText(l: MatcherLine): string {
  const parts: string[] = []
  if (l.packSize && l.packSize > 1) parts.push(`${l.packSize} x`)
  if (l.unitSize && l.unitSizeUom) parts.push(`${l.unitSize} ${l.unitSizeUom.toLowerCase()}`)
  else if (l.unit) parts.push(l.unit.toLowerCase())
  return parts.join(" ") || "not printed"
}

function monthlyAverage(readings: PricedReading[], months: string[]): (number | null)[] {
  return months.map((m) => {
    const inMonth = readings.filter((r) => r.at.toISOString().slice(0, 7) === m).map((r) => r.cost)
    return inMonth.length ? inMonth.reduce((t, v) => t + v, 0) / inMonth.length : null
  })
}

/**
 * The selected item, everything the deep dive draws. `lines` are the item's
 * own linked lines over `DIVE_MONTHS`; `candidates` its look-alikes.
 */
export function buildDive(input: {
  item: MatcherItem
  unit: string | null
  usual: number | null
  lines: MatcherLine[]
  candidates: Candidate[]
  day: Date
  uses: string[]
  onHand: Array<{ store: string; qty: number; at: Date }>
}): DiveData {
  const { item, unit, usual, lines, candidates, day } = input
  const months = monthKeys(day)
  const readings = readingsOf(lines, unit, item.conversion)
  const name = plainName(item.name)

  // One series per linked vendor, biggest first (at most three), then each look-alike.
  const byVendor = new Map<string, MatcherLine[]>()
  for (const l of lines) {
    const v = normalizeVendorName(l.invoice.vendorName)
    byVendor.set(v, [...(byVendor.get(v) ?? []), l])
  }
  const vendorOrder = [...byVendor.entries()].sort((a, b) => b[1].length - a[1].length)
  const series: DiveSeries[] = [
    ...vendorOrder.slice(0, 3).map(([v]) => ({ name: v, kind: "linked" as const, data: monthlyAverage(readings.filter((r) => r.vendor === v), months) })),
    ...candidates
      .filter((c) => c.readings.length > 0)
      .slice(0, 3)
      .map((c) => ({ name: `${c.group.vendor} (not linked)`, kind: c.status as TagKind, data: monthlyAverage(c.readings, months) })),
  ].filter((s) => s.data.some((v) => v !== null))

  const latest = latestByVendor(readings)
  const vendorRows: DiveVendorRow[] = [
    ...vendorOrder.map(([v, ls]) => {
      const newest = [...ls].sort((a, b) => (b.invoice.invoiceDate?.getTime() ?? 0) - (a.invoice.invoiceDate?.getTime() ?? 0))[0]
      const price = latest.get(v)?.cost ?? null
      return {
        key: `l:${v}`,
        vendor: v,
        billedAs: newest.productName,
        pack: packText(newest),
        price,
        priceText: price === null ? "can't tell" : `${perUnitText(price)} ${unitWords(unit)}`,
        last: newest.invoice.invoiceDate ? dayLabel(newest.invoice.invoiceDate) : "—",
        lines: ls.length,
        spend: ls.reduce((t, l) => t + l.extendedPrice, 0),
        kind: "linked" as TagKind,
        cheapest: false,
        lineIds: [],
        problem: null,
        storeless: 0,
      }
    }),
    ...candidates.map((c) => {
      const newest = [...c.group.lines].sort((a, b) => (b.invoice.invoiceDate?.getTime() ?? 0) - (a.invoice.invoiceDate?.getTime() ?? 0))[0]
      return {
        key: `c:${c.group.key}`,
        vendor: c.group.vendor,
        billedAs: c.group.name,
        pack: packText(newest),
        price: c.price,
        priceText: c.price === null ? "can't tell" : `${perUnitText(c.price)} ${unitWords(unit)}`,
        last: c.lastAt ? dayLabel(c.lastAt) : "—",
        lines: c.group.lines.length,
        spend: c.group.spend,
        kind: c.status as TagKind,
        cheapest: false,
        lineIds: c.lineIds,
        problem: c.problem,
        storeless: c.storeless,
      }
    }),
  ]
  const comparable = vendorRows.filter((r) => r.price !== null && (r.kind === "linked" || r.kind === "link"))
  const cheapRow = comparable.length >= 2 ? comparable.reduce((a, b) => (b.price! < a.price! ? b : a)) : null
  if (cheapRow) cheapRow.cheapest = true

  const newest = readings[readings.length - 1] ?? null
  const now = newest ? { price: newest.cost, vendor: newest.vendor, at: dayLabel(newest.at) } : null
  const cheapest = cheapRow ? { price: cheapRow.price!, vendor: cheapRow.vendor, kind: cheapRow.kind } : now ? { price: now.price, vendor: now.vendor, kind: "linked" as TagKind } : null

  const spendByMonth = months.map((m) =>
    lines.filter((l) => l.invoice.invoiceDate?.toISOString().slice(0, 7) === m).reduce((t, l) => t + l.extendedPrice, 0),
  )

  // The log: links made, grouped by day, vendor, spelling and how.
  const logs = new Map<string, DiveLogRow & { t: number }>()
  let unlogged = 0
  for (const l of lines) {
    if (!l.matchedAt) {
      unlogged++
      continue
    }
    const v = normalizeVendorName(l.invoice.vendorName)
    const k = `${l.matchedAt.toISOString().slice(0, 10)}|${v}|${l.sku ?? l.productName}|${l.matchSource ?? ""}`
    const row = logs.get(k)
    if (row) row.lines++
    else
      logs.set(k, {
        key: k,
        when: dayLabel(l.matchedAt),
        vendor: v,
        billedAs: l.productName,
        how: HOW[l.matchSource ?? ""] ?? "linked",
        lines: 1,
        t: l.matchedAt.getTime(),
      })
  }

  return {
    id: item.id,
    name,
    initial: name.charAt(0).toUpperCase() || "?",
    photo: matcherPhoto(item.name),
    category: item.category,
    unit,
    unitWords: unitWords(unit),
    now,
    cheapest,
    insight: insightOf({ unit, readings, vendorOrder: vendorOrder.map(([v]) => v), candidates, usual, day }),
    months: months.map(monthLabel),
    series,
    vendors: vendorRows,
    spend: spendByMonth,
    spendTotal: spendByMonth.reduce((t, v) => t + v, 0),
    log: [...logs.values()].sort((a, b) => b.t - a.t).map(({ t: _t, ...r }) => r),
    unloggedLines: unlogged,
    uses: input.uses,
    onHand: input.onHand.map((o) => ({ store: o.store, qty: o.qty, at: dayLabel(o.at) })),
  }
}

/**
 * One plain sentence from the numbers: how the main vendor's price moved over
 * the months shown, and what the cheapest look-alike charges.
 */
export function insightOf(input: {
  unit: string | null
  readings: LineReading[]
  vendorOrder: string[]
  candidates: Candidate[]
  usual: number | null
  day: Date
}): string {
  const { unit, readings, vendorOrder, candidates, day } = input
  const per = unitWords(unit)
  const parts: string[] = []
  const main = vendorOrder.find((v) => readings.some((r) => r.vendor === v))
  let mainLatest: number | null = null
  if (main) {
    const mine = readings.filter((r) => r.vendor === main)
    const months = monthKeys(day)
    const avg = monthlyAverage(mine, months)
    const firstI = avg.findIndex((v) => v !== null)
    let lastI = -1
    avg.forEach((v, i) => {
      if (v !== null) lastI = i
    })
    mainLatest = mine[mine.length - 1].cost
    if (firstI >= 0 && lastI > firstI) {
      const a = avg[firstI]!
      const b = avg[lastI]!
      const ch = Math.round((b / a - 1) * 100)
      parts.push(
        Math.abs(ch) < 2
          ? `${main} has held at about ${perUnitText(b)} ${per} since ${monthLabel(months[firstI])}.`
          : `${main} went from ${perUnitText(a)} ${per} in ${monthLabel(months[firstI])} to ${perUnitText(b)} in ${monthLabel(months[lastI])}, ${ch > 0 ? "up" : "down"} ${Math.abs(ch)}%.`,
      )
    } else {
      parts.push(`${main} charged ${perUnitText(mainLatest)} ${per} last time.`)
    }
  } else if (readings.length === 0) {
    parts.push(`No linked invoice line for this item could be priced ${per} in the last ${DIVE_MONTHS} months.`)
  }

  const priced = candidates.filter((c) => c.price !== null).sort((a, b) => a.price! - b.price!)
  const best = priced.find((c) => c.status === "link") ?? priced[0]
  if (best && best.price !== null) {
    parts.push(
      `${best.group.vendor} is ${perUnitText(best.price)}` +
        (best.status === "held" ? ", but that price is held until the pack is confirmed." : best.status === "link" ? ` on lines not linked yet.` : "."),
    )
    if (best.status === "link" && mainLatest !== null && best.price < mainLatest) {
      const since = new Date(day.getTime() - 30 * DAY_MS)
      const units = readings.filter((r) => r.at.getTime() >= since.getTime()).reduce((t, r) => t + r.qty, 0)
      const saved = (mainLatest - best.price) * units
      if (saved >= 1) parts.push(`At the last 30 days' amount, that is ${money(saved)} a month less.`)
    }
  }
  const question = candidates.find((c) => c.status === "question")
  if (question && !best) parts.push(`${question.group.vendor} sells something that looks like it, but its line can't be priced ${per} yet.`)
  return parts.join(" ")
}

/* -- the answer -------------------------------------------------------- */

export interface MatcherSummary {
  unlinkedLines: number
  unlinkedSpend: number
  linkLines: number
  linkSpend: number
  linkProducts: number
  heldProducts: number
  questionProducts: number
  needLines: number
  newProducts: number
  newLines: number
  newSpend: number
  feeLines: number
  feeSpend: number
}

export function summaryOf(unlinked: MatcherLine[], p: Proposals): MatcherSummary {
  const sum = (ls: MatcherLine[]) => ls.reduce((t, l) => t + l.extendedPrice, 0)
  const link = p.candidates.filter((c) => c.status === "link")
  const need = p.candidates.filter((c) => c.status !== "link")
  const pending = unlinked.filter((l) => l.canonicalIngredientId === null)
  return {
    unlinkedLines: pending.length,
    unlinkedSpend: sum(pending),
    linkLines: link.reduce((t, c) => t + c.group.lines.length, 0),
    linkSpend: link.reduce((t, c) => t + c.group.spend, 0),
    linkProducts: link.length,
    heldProducts: need.filter((c) => c.status === "held").length,
    questionProducts: need.filter((c) => c.status === "question").length,
    needLines: need.reduce((t, c) => t + c.group.lines.length, 0),
    newProducts: p.newProducts.length,
    newLines: p.newProducts.reduce((t, g) => t + g.lines.length, 0),
    newSpend: p.newProducts.reduce((t, g) => t + g.spend, 0),
    feeLines: p.fees.length,
    feeSpend: sum(p.fees),
  }
}

/** The page's one sentence. */
export function answerOf(s: MatcherSummary): string {
  if (s.unlinkedLines === 0) return `Every invoice line from the last ${CANDIDATE_DAYS} days is linked to one of your items.`
  const lines = (n: number) => `${n.toLocaleString("en-US")} ${n === 1 ? "line" : "lines"}`
  const head = `${lines(s.unlinkedLines)} worth ${money(s.unlinkedSpend)} from the last ${CANDIDATE_DAYS} days ${s.unlinkedLines === 1 ? "is" : "are"} not linked to one of your items.`
  const can =
    s.linkProducts > 0
      ? ` The Matcher can pair ${lines(s.linkLines)} (${money(s.linkSpend)}) with an item you already have, one click each.`
      : " The Matcher found nothing it can pair in one click."
  const needParts = [
    s.heldProducts > 0 ? `${s.heldProducts} held for a price check` : null,
    s.questionProducts > 0 ? `${s.questionProducts} with a question` : null,
  ].filter(Boolean)
  const need = needParts.length ? ` ${needParts.join(" and ")} need you first.` : ""
  const rest = s.newProducts > 0 ? ` ${s.newProducts} look like new products.` : ""
  return head + can + need + rest
}
