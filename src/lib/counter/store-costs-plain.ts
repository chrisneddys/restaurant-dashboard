import { money, plural } from "@/lib/counter/format"
import { STORE_COST } from "@/lib/counter/page-words"

/** What a store's monthly costs come to, and what is missing from them, said once for the P&L and Stores. */

/** The P&L line that holds every monthly cost but rent and pay. */
export const OTHER_COSTS = "Cleaning, linen and other"

export type StoreCostKey = keyof typeof STORE_COST

export const STORE_COST_KEYS = ["rent", "fixedPay", "cleaning", "linen"] as const satisfies readonly StoreCostKey[]

const list = (xs: string[]) =>
  xs.length <= 1 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`

/** "Hollywood's rent, fixed pay, cleaning and linen come to $14,200 a month, $3,266 of it in these 7 days." */
export function storeCostWords(o: {
  name: string
  monthly: number
  inRange: number
  days: number
  /** Other monthly costs on file, which this total leaves out. */
  others?: number
}): string {
  const costs = list(STORE_COST_KEYS.map((k) => STORE_COST[k].toLowerCase()))
  const others = o.others ?? 0
  return (
    `${o.name}'s ${costs} come to ${money(o.monthly)} a month, ` +
    `${money(o.inRange)} of it in ${o.days === 1 ? "this day" : `these ${o.days} days`}.` +
    (others > 0 ? ` That leaves out ${plural(others, "other monthly cost")} on file.` : "")
  )
}

/** What is not entered, and a fixed pay of $0. Empty when every cost is on file. */
export function missingCostWords(missing: StoreCostKey[], zeroFixedPay: boolean): string {
  const out: string[] = []
  if (missing.length > 0) {
    const names = list(missing.map((k) => STORE_COST[k].toLowerCase()))
    out.push(
      `${names.charAt(0).toUpperCase()}${names.slice(1)} ${missing.length === 1 ? "is" : "are"} not entered, ` +
        `so ${missing.length === 1 ? "it counts" : "they count"} as nothing and Kept reads high.`,
    )
  }
  if (zeroFixedPay) {
    out.push(`${STORE_COST.fixedPay} is set to $0. If someone here is on salary, enter it so Kept is right.`)
  }
  return out.join(" ")
}
