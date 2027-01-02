import { isFeeRow } from "@/lib/invoice-charges"
import { lowerName } from "@/lib/counter/inventory-home"
import { priorKey } from "@/lib/invoice-pack-prior"
import { PAST_DUE_HANDLED } from "@/lib/counter/past-due"

/**
 * Goods on a bill at no charge (#572). Six cases of ice cream mix at $0 are
 * either a make-good, which is stock in the freezer, or a line the vendor shorted
 * and printed anyway, which never came. Only a person knows, so the app asks.
 *
 * The answer is kept on the bill as a `no_charge` entry of `reviewReasons`,
 * beside the reasons a bill was held but never one of them: every reader of
 * those takes `heldReasons`. "No" sets the line's quantity to 0, which is how
 * stock reads it as not delivered, and the entry keeps the printed quantity.
 */
export const NO_CHARGE = "no_charge" as const

export interface NoChargeAnswer {
  lineId: string
  arrived: boolean
  /** What the bill prints. */
  quantity: number
}

const kindOf = (r: unknown) => (r && typeof r === "object" && "kind" in r ? r.kind : null)

/** What a bill was held or marked for, without what the owner has answered: free lines, and past due notices. */
export function heldReasons(reviewReasons: unknown): unknown[] {
  return Array.isArray(reviewReasons) ? reviewReasons.filter((r) => kindOf(r) !== NO_CHARGE && kindOf(r) !== PAST_DUE_HANDLED) : []
}

export function noChargeAnswers(reviewReasons: unknown): Map<string, NoChargeAnswer> {
  const out = new Map<string, NoChargeAnswer>()
  if (!Array.isArray(reviewReasons)) return out
  for (const r of reviewReasons) {
    if (kindOf(r) !== NO_CHARGE) continue
    const { lineId, arrived, quantity } = r as Record<string, unknown>
    if (typeof lineId === "string" && typeof arrived === "boolean" && typeof quantity === "number") out.set(lineId, { lineId, arrived, quantity })
  }
  return out
}

interface FreeLine {
  productName: string
  sku: string | null
  quantity: number
  unitPrice: number
  extendedPrice: number
}

/**
 * Goods with a count and a $0 total. Not a fee, and not a line whose price was
 * read into its quantity (Premier 2357689 reads 3.19 lb at $3.19, total $0).
 */
export function isFreeLine(l: FreeLine): boolean {
  return l.quantity > 0 && Math.abs(l.extendedPrice) < 0.005 && !!l.sku?.trim() && !isFeeRow(l) && !(l.unitPrice > 0 && l.unitPrice === l.quantity)
}

/** Free lines are only asked about for goods this vendor normally charges for. */
export function chargedKeys(lines: Iterable<{ vendorName: string; sku: string | null; extendedPrice: number }>): Set<string> {
  const out = new Set<string>()
  for (const l of lines) {
    const key = l.extendedPrice > 0 ? priorKey(l.vendorName, l.sku) : null
    if (key) out.add(key)
  }
  return out
}

export function isAsked(vendorName: string, l: FreeLine, charged: ReadonlySet<string>): boolean {
  return isFreeLine(l) && charged.has(priorKey(vendorName, l.sku) ?? "")
}

/** "6 cases of ice cream mix at no charge. Did they arrive?" */
export function askWords(qty: string, name: string): string {
  return `${qty} of ${lowerName(name)} at no charge. Did ${/^1 /.test(qty) ? "it" : "they"} arrive?`
}
