"use server"

import { revalidatePath } from "next/cache"
import {
  completeStockCount,
  saveStockCountLine,
} from "@/app/actions/inventory/stock-count-actions"

/**
 * WHAT THE COUNT SESSION PAGE NEEDS TO STOP BEING A DEAD END.
 *
 * `beginStockCount` above pushes the owner to
 * `/dashboard/operations/inventory/counts/<id>`; `recordCountLine` below is the
 * input on that page. `saveStockCountLine` upserts per (count, ingredient), so
 * re-entering a number corrects it rather than doubling it, and the page can
 * save on every blur without inventing a dirty-tracking layer.
 *
 * `estimatedQtyAtCount` is the expectation taken at `StockCount.startedAt` —
 * one as-of moment for every line on the session — and it travels back down
 * with the line, because it is the training target the model is later scored
 * against. Recomputing it at save time would both score the model on a number
 * it produced after seeing the answer and put a recipe walk in front of a
 * write that happens in a walk-in on one bar of signal.
 *
 * The page's copy of it comes from `loadCountEntry` in
 * `@/lib/counter/adapters/stock-counts` (six store-wide queries via
 * `loadStoreInventoryContext`). An action-layer `loadCountEntry` lived here
 * once, built on `getCountEntryData`, which computes the same figure one
 * ingredient at a time (measured at 180s for a 76-ingredient catalogue);
 * nothing called it and it is gone. The estimate is null for an ingredient
 * with no CLOSED count behind it to be expected from; `saveStockCountLine`
 * leaves the column alone in that case rather than nulling what is already
 * there.
 */
export async function recordCountLine(input: {
  stockCountId: string
  ingredientId: string
  qty: number
  unit: string
  estimate: number | null
}): Promise<{ ok: true } | { ok: false; error: string }> {
  const result = await saveStockCountLine({
    stockCountId: input.stockCountId,
    canonicalIngredientId: input.ingredientId,
    nativeQty: input.qty,
    nativeUnit: input.unit,
    estimatedQtyAtCount: input.estimate,
  })
  if (result === null) return { ok: false, error: "not_signed_in" }
  if (!result.ok) return { ok: false, error: result.error }
  return { ok: true }
}

/**
 * Closing the count is what makes it count — literally. `StockCount.status`
 * has never once been COMPLETED on this account, and the inventory pages read
 * completed counts to calibrate the on-hand model, so every count ever taken
 * here has been invisible to the thing it exists to feed.
 */
export async function finishStockCount(
  stockCountId: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const result = await completeStockCount({ stockCountId })
  if (result === null) return { ok: false, error: "not_signed_in" }
  if (!result.ok) return { ok: false, error: result.error }
  // The count's own page (where Finish is pressed), the counts list and the
  // inventory page all show its status, on the desk and the phone. Done here
  // so the client needs no router.refresh() on top.
  revalidatePath("/dashboard/operations/inventory", "layout")
  revalidatePath("/m/operations/inventory", "layout")
  return { ok: true }
}
