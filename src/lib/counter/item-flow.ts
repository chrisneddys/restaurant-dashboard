import type { InventoryAdjustmentReason } from "@/generated/prisma/enums"

/**
 * The one function that owns short.
 *
 * An item's stock is a flow: what was on hand at the start, what came in,
 * what is on hand at the end (used = start + came in − end), and where the
 * used stock went — sold, trimmed off the plate, thrown out or logged for
 * another reason. Whatever is left over is short. Before this module, the
 * count report, the item page and the draft orders each subtracted that
 * flow on their own, so the same item could show two different shorts. Every
 * page that prints a came-in, sold, trim, logged or short figure calls this
 * function, and there is no second implementation to drift from — the same
 * rule `prime-cost.ts` follows for prime cost.
 *
 * TRIM. A recipe's trim factor says how much of the raw item a sold portion
 * really uses, so the trim quantity is `sold × (1/factor − 1)`. It counts
 * only once it has been measured (`measuredAt` set). A factor that was typed
 * in but never measured is a guess, and a guess must not hide a real short,
 * so an unmeasured trim subtracts nothing and says so with
 * `{ state: "not_measured" }`.
 *
 * WASTE. Stock that left the shelf unsold splits in two. THROWN_OUT_REASONS
 * are waste (dropped, burnt, remade, expired, damaged). Everything else —
 * theft, supplier returns, other — is `otherLogged`. Both are subtracted from
 * used, so a logged loss explains a short rather than adding to it.
 *
 * MOVES BETWEEN STORES (2026-12-17). Stock carried to another store
 * (`StockTransfer`) is `movedOut` at the sending store and `movedIn` at the
 * receiving one, both in recipe units and both known (0 when there was
 * none). They are part of what the store had to use, so
 *
 *   used    = start + came in + moved in − moved out − end
 *   short   = used − sold − trim − thrown out − other logged
 *   on hand = start + came in + moved in − moved out − sold − trim − logged
 *
 * A move never makes an unknown figure known: with start, came in, end or
 * sold unknown the short is still null, never 0.
 */

/** The item's trim factor and how it was measured. See the module note. */
export type TrimInfo = {
  factor: number
  measuredAt: Date | null
  spread: number | null
  note: string | null
}

/** One logged adjustment against the item, in recipe units. */
export type LoggedEntry = { reason: InventoryAdjustmentReason; qty: number }

export type ItemFlowInput = {
  start: number | null; cameIn: number | null; end: number | null // recipe units
  sold: number | null; trim: TrimInfo; logged: ReadonlyArray<LoggedEntry>; cost: number | null
  /** Carried in from / out to other stores in the window, recipe units. Left out: none. */
  movedIn?: number; movedOut?: number
}

export type ItemFlow = {
  used: number | null; sold: number | null
  /** qty is null when sold is unknown: unknown is null, never 0. */
  trim: { state: "measured"; qty: number | null } | { state: "not_measured" }
  thrownOut: number; otherLogged: number
  /** Carried in from / out to other stores in the window, recipe units; 0 when none. */
  movedIn: number; movedOut: number
  short: number | null; shortDollars: number | null
  /** short ÷ used within ±spread; null when no spread or no used. */
  withinSpread: boolean | null
}

/** Logged reasons that are waste: the stock was made or thrown away. */
export const THROWN_OUT_REASONS: ReadonlySet<InventoryAdjustmentReason> = new Set<InventoryAdjustmentReason>([
  "DROPPED",
  "BURNT",
  "REMAKE",
  "EXPIRY",
  "DAMAGE",
])

function isNumber(n: number | null): n is number {
  return typeof n === "number"
}

/** A trim factor counts only once it has been measured. See the module note. */
export function isTrimMeasured(trim: TrimInfo): boolean {
  return trim.measuredAt !== null && trim.factor > 0
}

function trimOf(trim: TrimInfo, sold: number | null): ItemFlow["trim"] {
  // An unmeasured trim is not subtracted. A measured trim with no sold count
  // has nothing to scale: qty is null (unknown).
  return isTrimMeasured(trim)
    ? { state: "measured", qty: isNumber(sold) ? sold * (1 / trim.factor - 1) : null }
    : { state: "not_measured" }
}

function loggedOf(logged: ReadonlyArray<LoggedEntry>): { thrownOut: number; otherLogged: number } {
  let thrownOut = 0
  let otherLogged = 0
  for (const entry of logged) {
    if (THROWN_OUT_REASONS.has(entry.reason)) thrownOut += entry.qty
    else otherLogged += entry.qty
  }
  return { thrownOut, otherLogged }
}

/**
 * On hand now, with no second count: start + came in − sold − trim − thrown
 * out − other logged. `end` is not read. Null when start, came in or sold is
 * not known. With both counts, end = on hand − short.
 */
export function onHand(input: ItemFlowInput): number | null {
  const { start, cameIn, sold } = input
  if (!isNumber(start) || !isNumber(cameIn) || !isNumber(sold)) return null
  const trim = trimOf(input.trim, sold)
  const trimQty = trim.state === "measured" && trim.qty !== null ? trim.qty : 0
  const { thrownOut, otherLogged } = loggedOf(input.logged)
  const { movedIn, movedOut } = movesOf(input)
  return start + cameIn + movedIn - movedOut - sold - trimQty - thrownOut - otherLogged
}

/** Moves in and out, 0 when none: a move is always known. */
function movesOf(input: Pick<ItemFlowInput, "movedIn" | "movedOut">): { movedIn: number; movedOut: number } {
  return { movedIn: input.movedIn ?? 0, movedOut: input.movedOut ?? 0 }
}

export function itemFlow(input: ItemFlowInput): ItemFlow {
  const { start, cameIn, end, sold, trim, logged, cost } = input
  const { movedIn, movedOut } = movesOf(input)

  const used = isNumber(start) && isNumber(cameIn) && isNumber(end) ? start + cameIn + movedIn - movedOut - end : null

  const trimResult = trimOf(trim, sold)
  const trimQty = trimResult.state === "measured" && trimResult.qty !== null ? trimResult.qty : 0

  const { thrownOut, otherLogged } = loggedOf(logged)

  const short =
    used !== null && isNumber(sold)
      ? used - sold - trimQty - thrownOut - otherLogged
      : null

  const shortDollars = short !== null && isNumber(cost) ? short * cost : null

  const withinSpread =
    isNumber(trim.spread) && used !== null && used !== 0 && short !== null
      ? Math.abs(short / used) <= trim.spread
      : null

  return {
    used,
    sold,
    trim: trimResult,
    thrownOut,
    otherLogged,
    movedIn,
    movedOut,
    short,
    shortDollars,
    withinSpread,
  }
}
