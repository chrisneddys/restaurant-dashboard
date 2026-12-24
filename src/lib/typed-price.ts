import { laDateOf } from "@/lib/dashboard-utils"

/**
 * The LA day a hand-typed price starts from, as YYYY-MM-DD. Days before it are
 * priced off their own bills, and a bill dated on or before it does not
 * replace the typed price.
 */
export function typedPriceDay(costUpdatedAt: Date | null | undefined): string | null {
  return costUpdatedAt ? laDateOf(costUpdatedAt) : null
}
