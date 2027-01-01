// Vendor+SKU pack-shape priors — data-driven correction of LLM pack-split
// mistakes at invoice-sync time.
//
// Restaurant supply is overwhelmingly repeat purchase: the same (vendor, sku)
// arrives week after week with an identical physical case, yet each extraction
// re-derives the PACK/SIZE split from a noisy fused column and lands on a
// different shape (Sysco 7370699 "Greeno Cup PET 20 oz" has been extracted
// nine different ways). This module votes over the shapes already stored for
// a (vendor, sku) and, when a stable majority exists, overrides a
// freshly-extracted line that disagrees — a generalized, data-driven
// KNOWN_SKU_PACK_PROFILES.
//
// Kept free of Prisma / I/O: the sync route fetches prior rows and passes
// them in, so tests exercise the voting and application logic directly.

import type { InvoiceExtraction, InvoiceExtractionLineItem } from "@/types/invoice"
import { canonicalizeUnit, convert } from "@/lib/unit-conversion"
import { isNameSizeReadAsCount, isThousandReadAsMillion, looksLikePaperCountPack } from "@/lib/invoice-sanity"
import { COST_SPIKE_THRESHOLD } from "@/lib/invoice-line-shape"
import { normalizeVendorName } from "@/lib/vendor-normalize"

/** Minimum agreeing prior lines before a shape is trusted as a prior. */
export const PRIOR_MIN_SUPPORT = 3
/**
 * Fewer are enough when most agree and the case still costs the same: Coke
 * Zero syrup "5X1" was read as 15 × 1 GAL after two bills at 5 GAL, at the same
 * price to the cent (#567).
 */
const SAME_PRICE_SUPPORT = 2
/** Case prices this close are the same price. */
const SAME_PRICE = 0.02

export interface PriorShapeRow {
  vendorName: string | null
  sku: string | null
  productName: string
  category: string | null
  unit: string | null
  packSize: number | null
  unitSize: number | null
  unitSizeUom: string | null
  /**
   * The owner approved the invoice this line is on. An approved shape has
   * been checked by a person, so it carries a full prior's weight on its own:
   * IFS portion cups 61250CS were approved once as 20×125 CT, and the next
   * delivery read "2 OZ" from the name and sat in review for it.
   */
  approved?: boolean
  /** What one order unit cost on that bill. */
  unitPrice?: number | null
  /** Held on its own bill because an earlier one reads another pack: never votes, but a second such read settles the doubt (`packDoubt`). */
  disputed?: boolean
}

export interface PackShapePrior {
  unit: string
  packSize: number
  unitSize: number
  unitSizeUom: string
  /** Votes for the winning shape group. */
  support: number
  /** Total eligible voting lines. */
  eligible: number
  /**
   * Set when the history is too thin to trust on its own: the prior then holds
   * only for a line whose case costs one of these.
   */
  onlyAtPrices?: number[]
}

interface PackPriorCorrection {
  lineNumber: number
  sku: string
  productName: string
  from: { packSize: number | null; unitSize: number | null; unitSizeUom: string | null }
  to: { packSize: number; unitSize: number; unitSizeUom: string }
  support: number
  eligible: number
}

const MASS_VOLUME_CLASSES = new Set([
  "lb", "oz", "g", "kg",
  "gal", "qt", "pt", "cup", "fl oz", "ml", "l",
])

/**
 * Collapse a raw unitSizeUom into a comparison class so synonym noise
 * (CT / EA / PC / null on count goods, G / GR / GRAM on packets) doesn't
 * fracture the vote. Unrecognized tokens pass through lowercased; a missing
 * uom on a packed line means "count" in practice.
 */
function uomClass(uom: string | null | undefined): string {
  const canonical = canonicalizeUnit(uom)
  if (canonical) return canonical
  const cleaned = uom?.trim().toLowerCase() ?? ""
  return cleaned === "" ? "each" : cleaned
}

/**
 * The name-leak signature: on count-pack paper goods (cups, lids, gloves,
 * bags…) a mass/volume unitSizeUom is essentially always the model promoting
 * a container volume printed in the product NAME ("CUP PET 20 OZ") into the
 * pack fields. Such shapes are excluded from voting — the physical case is
 * counted, not weighed.
 */
function isNameLeakProneShape(row: PriorShapeRow): boolean {
  return (
    MASS_VOLUME_CLASSES.has(uomClass(row.unitSizeUom)) &&
    looksLikePaperCountPack(row)
  )
}

/** Stored before the reader knew better: a bag's own size, or "1M" as a million (#577). Never evidence. */
const isMisreadCount = (row: PriorShapeRow) => isNameSizeReadAsCount(row) || isThousandReadAsMillion(row)

/**
 * Undo a pack and a size run together. Sysco prints "12  60 CT" in two narrow
 * columns, and most reads of cups 7064586 came back as 1 × 1260 instead of
 * 12 × 60; lids 7473477 as 1 × 1285 instead of 12 × 85. There the misread is
 * the majority, so a plain vote would "correct" the good bills to it.
 *
 * Only when the same code was also read split, digit for digit, on two bills
 * or on one the owner approved, and never against a bill the owner approved as
 * one number: a single stray 2 × 50 must not turn nine good 1 × 250s into 100.
 */
function splitRunTogether(rows: PriorShapeRow[]): PriorShapeRow[] {
  const keyOf = (r: PriorShapeRow, digits: string) => `${r.unit?.trim().toUpperCase() ?? ""}|${uomClass(r.unitSizeUom)}|${digits}`
  const splits = new Map<string, { packSize: number; unitSize: number; bills: number }>()
  const whole = new Set<string>()
  for (const row of rows) {
    const { packSize, unitSize, approved } = row
    if (packSize == null || unitSize == null) continue
    if (packSize > 1 && unitSize > 1) {
      const key = keyOf(row, `${packSize}${unitSize}`)
      const seen = splits.get(key)
      const bills = approved ? SPLIT_MIN_BILLS : 1
      if (!seen) splits.set(key, { packSize, unitSize, bills })
      else if (seen.packSize === packSize) seen.bills += bills
    } else if (packSize === 1 && approved) whole.add(keyOf(row, String(unitSize)))
  }
  if (splits.size === 0) return rows
  return rows.map((row) => {
    if (row.packSize !== 1) return row
    const key = keyOf(row, String(row.unitSize))
    const split = splits.get(key)
    if (!split || split.bills < SPLIT_MIN_BILLS || whole.has(key)) return row
    return { ...row, packSize: split.packSize, unitSize: split.unitSize }
  })
}

/** Bills that must state the split before it overrules the run-together number. */
const SPLIT_MIN_BILLS = 2

/** Same order unit, same kind of size, same amount in the case. */
export function samePackShape(
  row: Pick<PriorShapeRow, "unit" | "packSize" | "unitSize" | "unitSizeUom">,
  pack: Pick<PackShapePrior, "unit" | "packSize" | "unitSize" | "unitSizeUom">,
): boolean {
  if (row.packSize == null || row.unitSize == null) return false
  const total = (p: number, u: number) => Math.round(p * u * 1e6) / 1e6
  return (
    (row.unit?.trim().toUpperCase() ?? "") === pack.unit &&
    uomClass(row.unitSizeUom) === uomClass(pack.unitSizeUom) &&
    total(row.packSize, row.unitSize) === total(pack.packSize, pack.unitSize)
  )
}

interface ShapeVote {
  count: number
  prices: number[]
  /** Exact (packSize, unitSize, rawUom) representations seen in this group. */
  exemplars: Map<string, { count: number; packSize: number; unitSize: number; uomRaw: string | null }>
}

/**
 * Vote over the pack shapes previously stored for one (vendor, sku).
 *
 * Shapes agree when they share (order unit, uom class, packSize × unitSize) —
 * so 10×100 CT and 1×1000 CT are the same vote, and CT/EA/null noise
 * collapses. The winner must reach PRIOR_MIN_SUPPORT votes AND a strict
 * majority of eligible lines. Catch-weight lines (order unit and size uom in
 * the same class, e.g. LB/LB meat) never vote: their per-case weights
 * legitimately differ on every invoice.
 *
 * Returns the modal exact split of the winning group, or null when history
 * is too thin or too contested to trust.
 */
export function derivePackShapePrior(rows: PriorShapeRow[]): PackShapePrior | null {
  const votes = new Map<string, ShapeVote>()
  let eligible = 0

  for (const row of splitRunTogether(rows)) {
    if (row.disputed || isMisreadCount(row)) continue
    const unit = row.unit?.trim().toUpperCase() ?? ""
    const packSize = row.packSize
    const unitSize = row.unitSize
    if (
      unit === "" ||
      packSize == null || !isFinite(packSize) || packSize <= 0 ||
      unitSize == null || !isFinite(unitSize) || unitSize <= 0
    ) {
      continue
    }

    const sizeClass = uomClass(row.unitSizeUom)
    const orderCanonical = canonicalizeUnit(row.unit)
    // Catch-weight / already-in-base shape: quantity is the total, pack fields
    // are per-delivery metadata. Never a stable prior.
    if (orderCanonical != null && orderCanonical === sizeClass) continue

    if (isNameLeakProneShape(row)) continue

    const weight = row.approved ? PRIOR_MIN_SUPPORT : 1
    eligible += weight
    const totalBase = Math.round(packSize * unitSize * 1e6) / 1e6
    const groupKey = `${unit}|${sizeClass}|${totalBase}`
    const vote = votes.get(groupKey) ?? { count: 0, prices: [] as number[], exemplars: new Map() }
    vote.count += weight
    if (row.unitPrice != null && row.unitPrice > 0) vote.prices.push(row.unitPrice)
    const uomRaw = row.unitSizeUom?.trim().toUpperCase() ?? null
    const exactKey = `${packSize}|${unitSize}|${uomRaw ?? ""}`
    const exemplar = vote.exemplars.get(exactKey) ?? { count: 0, packSize, unitSize, uomRaw }
    exemplar.count += weight
    vote.exemplars.set(exactKey, exemplar)
    votes.set(groupKey, vote)
  }

  let winnerKey: string | null = null
  let winner: ShapeVote | null = null
  for (const [key, vote] of votes) {
    if (!winner || vote.count > winner.count) {
      winner = vote
      winnerKey = key
    }
  }
  if (!winner || winnerKey == null) return null
  const thin = winner.count < PRIOR_MIN_SUPPORT
  if (thin && (winner.count < SAME_PRICE_SUPPORT || winner.prices.length === 0)) return null
  if (winner.count * 2 <= eligible) return null

  // Modal exact split within the winning group; prefer representations that
  // carry a real uom so the output is always usable downstream.
  const exemplars = [...winner.exemplars.values()].sort((a, b) => {
    if (b.count !== a.count) return b.count - a.count
    if ((a.uomRaw == null) !== (b.uomRaw == null)) return a.uomRaw == null ? 1 : -1
    return 0
  })
  const best = exemplars.find((e) => e.uomRaw != null) ?? exemplars[0]
  if (!best || best.uomRaw == null) return null

  const unit = winnerKey.slice(0, winnerKey.indexOf("|"))
  return {
    unit,
    packSize: best.packSize,
    unitSize: best.unitSize,
    unitSizeUom: best.uomRaw,
    support: winner.count,
    eligible,
    ...(thin ? { onlyAtPrices: winner.prices } : {}),
  }
}

/** A prior built on two bills speaks only for a case at the price they paid. */
function priorHolds(prior: PackShapePrior, line: Pick<InvoiceExtractionLineItem, "unitPrice">): boolean {
  return prior.onlyAtPrices === undefined || prior.onlyAtPrices.some((p) => Math.abs(line.unitPrice - p) <= p * SAME_PRICE)
}

/**
 * Vendors print under several name variants ("Sysco" vs "Sysco Los Angeles,
 * Inc."), so priors key on the brand stem: the first alphanumeric token of
 * the lowercased vendor name, after aliases: IFS's fresh reads say "Imperial
 * Brady" while its stored invoices say "Individual FoodService", and keyed on
 * the raw name the portion cups approved as 20 × 125 CT never met the next
 * delivery read as 20 × 2 OZ (IFS 43704487, 2026-10-28).
 */
function vendorStem(vendorName: string | null | undefined): string | null {
  if (!vendorName) return null
  const token = normalizeVendorName(vendorName)
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .trim()
    .split(/\s+/)[0]
  return token && token.length > 0 ? token : null
}

/** Stable map key for a (vendor stem, sku) pair, or null when either is missing. */
export function priorKey(vendorName: string | null, sku: string | null): string | null {
  const stem = vendorStem(vendorName)
  const cleanSku = sku?.trim() ?? ""
  if (!stem || cleanSku === "") return null
  return `${stem}|${cleanSku}`
}

/**
 * Group prior rows by (vendor stem, sku) and derive a prior for each group.
 * Groups whose history is too thin or contested simply don't appear.
 */
export function buildPackShapePriors(rows: PriorShapeRow[]): Map<string, PackShapePrior> {
  const priors = new Map<string, PackShapePrior>()
  for (const [key, bucket] of groupPackHistory(rows)) {
    const prior = derivePackShapePrior(bucket)
    if (prior) priors.set(key, prior)
  }
  return priors
}

/** Prior rows by `priorKey`. */
export function groupPackHistory(rows: PriorShapeRow[]): Map<string, PriorShapeRow[]> {
  const grouped = new Map<string, PriorShapeRow[]>()
  for (const row of rows) {
    const key = priorKey(row.vendorName, row.sku)
    if (!key) continue
    const bucket = grouped.get(key)
    if (bucket) bucket.push(row)
    else grouped.set(key, [row])
  }
  return grouped
}

/** What one case of an item holds, as the owner saved it on Sizes & list. */
export interface SavedCase {
  amount: number
  /** The item's recipe unit. */
  unit: string
}

/**
 * A line's case as a multiple of the saved one (1 = the same), or null when the
 * two can't be compared: not sold by the case, no pack read, or a size in
 * another kind of unit ("2 × 9 IN" of containers counted one by one).
 */
function caseAgainstSaved(
  row: Pick<PriorShapeRow, "unit" | "packSize" | "unitSize" | "unitSizeUom">,
  saved: SavedCase | undefined,
): number | null {
  if (!saved || !(saved.amount > 0) || row.unit?.trim().toUpperCase() !== "CS" || !row.packSize || !row.unitSize) return null
  const [from, to] = [uomClass(row.unitSizeUom), uomClass(saved.unit)]
  const per = from === to ? 1 : convert(1, from, to)
  return per == null ? null : (row.packSize * row.unitSize * per) / saved.amount
}

const agrees = (ratio: number) => Math.abs(ratio - 1) <= SAME_PRICE
/** Too far off to be another pack of the same item: that is a misread. */
const farOff = (ratio: number) => ratio >= COST_SPIKE_THRESHOLD || ratio <= 1 / COST_SPIKE_THRESHOLD

/**
 * Earlier reads that cannot be right, taken out before they vote: ketchup
 * packets were read as 10 × 9 GM on three bills where the case holds 1,000, and
 * three votes would have turned the next right bill into the misread (#577). A
 * read the owner approved stays.
 */
export function withoutMisreads(rows: PriorShapeRow[], saved: ReadonlyMap<string, SavedCase>): PriorShapeRow[] {
  return rows.filter((r) => {
    if (r.approved) return true
    const ratio = caseAgainstSaved(r, saved.get(priorKey(r.vendorName, r.sku) ?? ""))
    return ratio === null || !farOff(ratio)
  })
}

/** Earlier bills that must read the same case before it stands against the saved size. */
const SETTLES_SAVED = 2

/**
 * Two packs of the same goods hold different amounts. False when either is
 * missing or the two can't be compared ("24 × 16.9 OZ" and "24 × 500 ML").
 */
function amountsDiffer(a: Pick<PriorShapeRow, "packSize" | "unitSize" | "unitSizeUom">, b: typeof a): boolean {
  if (!a.packSize || !a.unitSize || !b.packSize || !b.unitSize) return false
  const [from, to] = [uomClass(a.unitSizeUom), uomClass(b.unitSizeUom)]
  const per = from === to ? 1 : convert(1, from, to)
  if (per == null) return false
  const [mine, theirs] = [a.packSize * a.unitSize * per, b.packSize * b.unitSize]
  return Math.abs(mine - theirs) > theirs * SAME_PRICE
}

/**
 * Why this account's own bills doubt a line's pack, or null.
 *
 * One earlier bill is too few to correct a pack from, but a case at the same
 * price holding another amount means one of the two was misread: a tray case
 * read 4 × 250 and then, at the same price, 1 × 425, and the second reading
 * more than doubled the price of a tray (#577). The line then prices nothing.
 *
 * The first bill can be the wrong one, so the doubt ends once the same amount
 * has been read on a second bill; from there the votes decide.
 *
 * The case size saved for the item is asked first. A line that agrees with it
 * is not doubted. One that disagrees is, until two earlier bills (or one the
 * owner approved) read the same: a vendor's case can really hold another
 * amount. Five times off or more is never another case, however often read.
 */
export function packDoubt(
  vendorName: string | null,
  line: InvoiceExtractionLineItem,
  history: Map<string, PriorShapeRow[]>,
  saved?: ReadonlyMap<string, SavedCase>,
): string | null {
  const key = priorKey(vendorName, line.sku)
  const rows = key ? history.get(key) : undefined
  const savedCase = key ? saved?.get(key) : undefined
  const ratio = caseAgainstSaved(line, savedCase)
  if (savedCase && ratio !== null) {
    if (agrees(ratio)) return null
    const alike = (rows ?? []).filter((r) => {
      const other = caseAgainstSaved(r, savedCase)
      return other !== null && agrees(other / ratio)
    })
    if (alike.some((r) => r.approved) || (!farOff(ratio) && alike.length >= SETTLES_SAVED)) return null
    const size = `${Math.round(savedCase.amount * 100) / 100} ${savedCase.unit}`
    return `the size saved for this item is ${size} a case, this bill reads ${line.packSize} × ${line.unitSize} ${line.unitSizeUom ?? "CT"}`
  }
  if (!rows) return null
  const unit = line.unit?.trim().toUpperCase() ?? ""
  const order = canonicalizeUnit(line.unit)
  // Sold by weight: the pack is that delivery's, and differs every time.
  if (unit === "" || (order != null && order === uomClass(line.unitSizeUom))) return null
  const same = rows.filter(
    (r) =>
      (r.unit?.trim().toUpperCase() ?? "") === unit &&
      Boolean(r.packSize && r.unitSize) &&
      !isMisreadCount(r) &&
      !isNameLeakProneShape(r),
  )
  if (same.some((r) => uomClass(r.unitSizeUom) === uomClass(line.unitSizeUom) && !amountsDiffer(line, r))) return null
  const other = same.find(
    (r) =>
      !r.disputed &&
      r.unitPrice != null &&
      r.unitPrice > 0 &&
      Math.abs(line.unitPrice - r.unitPrice) <= r.unitPrice * SAME_PRICE &&
      amountsDiffer(line, r),
  )
  if (!other) return null
  return `an earlier bill at the same price reads ${other.packSize} × ${other.unitSize} ${other.unitSizeUom ?? "CT"}, this one ${line.packSize} × ${line.unitSize} ${line.unitSizeUom ?? "CT"}`
}

function lineAgreesWithPrior(
  line: InvoiceExtractionLineItem,
  prior: PackShapePrior
): boolean {
  if (line.packSize == null || line.unitSize == null) return false
  if (line.packSize <= 0 || line.unitSize <= 0) return false
  if (uomClass(line.unitSizeUom) !== uomClass(prior.unitSizeUom)) return false
  const lineTotal = Math.round(line.packSize * line.unitSize * 1e6) / 1e6
  const priorTotal = Math.round(prior.packSize * prior.unitSize * 1e6) / 1e6
  return lineTotal === priorTotal
}

/**
 * True when this line's shape is the one the account has accepted for this
 * (vendor, sku) — the sanity checks take that history over their heuristics.
 */
export function lineMatchesPrior(
  vendorName: string | null,
  line: InvoiceExtractionLineItem,
  priors: Map<string, PackShapePrior>
): boolean {
  const key = priorKey(vendorName, line.sku)
  const prior = key ? priors.get(key) : undefined
  // Two bills are enough to correct a pack at the same price, not to wave a line past the checks.
  if (!prior || prior.onlyAtPrices !== undefined) return false
  if ((line.unit?.trim().toUpperCase() ?? "") !== prior.unit) return false
  return lineAgreesWithPrior(line, prior)
}

/**
 * Rewrite extraction lines whose pack shape disagrees with a strong
 * historical prior for the same (vendor, sku). Only fires when the line's
 * order unit matches the prior's (overriding across unit semantics would
 * corrupt quantity math). Arithmetically equivalent splits (10×100 vs
 * 1×1000 CT) are left untouched, and so is a line that agrees with the case
 * size saved for the item.
 *
 * Returns the (possibly new) extraction plus a correction record per
 * rewritten line for logging.
 */
export function applyPackShapePriors(
  extraction: InvoiceExtraction,
  priors: Map<string, PackShapePrior>,
  saved?: ReadonlyMap<string, SavedCase>,
): { extraction: InvoiceExtraction; corrections: PackPriorCorrection[] } {
  if (priors.size === 0) return { extraction, corrections: [] }

  const corrections: PackPriorCorrection[] = []
  let changed = false
  const lineItems = extraction.lineItems.map((line) => {
    if (!line.sku) return line
    const key = priorKey(extraction.vendorName, line.sku)
    if (!key) return line
    const prior = priors.get(key)
    if (!prior || !priorHolds(prior, line)) return line

    if ((line.unit?.trim().toUpperCase() ?? "") !== prior.unit) return line
    if (lineAgreesWithPrior(line, prior)) return line
    // The bill and the size the owner saved say the same: older bills don't overrule both.
    const ratio = caseAgainstSaved(line, saved?.get(key))
    if (ratio !== null && agrees(ratio)) return line

    corrections.push({
      lineNumber: line.lineNumber,
      sku: line.sku,
      productName: line.productName,
      from: { packSize: line.packSize, unitSize: line.unitSize, unitSizeUom: line.unitSizeUom },
      to: { packSize: prior.packSize, unitSize: prior.unitSize, unitSizeUom: prior.unitSizeUom },
      support: prior.support,
      eligible: prior.eligible,
    })
    changed = true
    return {
      ...line,
      packSize: prior.packSize,
      unitSize: prior.unitSize,
      unitSizeUom: prior.unitSizeUom,
    }
  })

  return {
    extraction: changed ? { ...extraction, lineItems } : extraction,
    corrections,
  }
}
