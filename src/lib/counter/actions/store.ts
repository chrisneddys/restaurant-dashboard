"use server"

import { revalidatePath } from "next/cache"
import { createStore, deleteStore, updateStore } from "@/app/actions/store-actions"
import { setStoreTargetCogsPct, setStoreTargetLaborPct } from "@/app/actions/cogs-actions"
import {
  createStoreFixedExpense,
  deleteStoreFixedExpense,
  updateStoreFixedExpense,
} from "@/app/actions/store/fixed-expense-actions"

/**
 * The Counter layer's write path for the store file — same shape as
 * `./recipe.ts`, `./stock-count.ts` and `./settings.ts`.
 *
 * `updateStore` validates the whole store, so the name has to travel with any
 * change or its `min(1)` rejects it. Commission rates arrive here as
 * PERCENTS (25 = 25%) and travel as percents — see `saveStoreFile`.
 *
 * `targetCogsPct` is deliberately absent: `updateStoreSchema` does not accept
 * it, so no form can set it and the store file says so rather than offering a
 * field that silently does nothing.
 */
export interface StoreFileEdit {
  /* Commission rates below are PERCENTS, e.g. 25 for 25%. */
  name: string
  address: string | null
  phone: string | null
  fixedMonthlyRent: number | null
  fixedMonthlyLabor: number | null
  fixedMonthlyTowels: number | null
  fixedMonthlyCleaning: number | null
  uberCommissionRate: number
  doordashCommissionRate: number
  /** Blank (null) clears it: "not known", never free. */
  uberPickupCommissionRate: number | null
  doordashPickupCommissionRate: number | null
  grubhubCommissionRate: number | null
  /** Employer payroll tax, a PERCENT (7.65). Blank (null) clears it: labor is wages only. */
  employerPayrollTaxRate: number | null
  /** Dollars a drawer count may be off before the Cash tab marks it. Null leaves it as it is. */
  cashShortLimit: number | null
  /** Present only when the owner changed it — see `saveStoreFile`. */
  lifecycleStage?: "pre_open" | "warming_up" | "ready"
}

/** A blank clears the value; `updateStore` reads "" as null and absent as unchanged. */
/**
 * The store file lives at /dashboard/stores/[id] and /m/stores/[id]/edit, and
 * the lists above both read what it saves. The underlying actions revalidate
 * only desk paths (and fixed costs only the exact list path), so the Counter
 * layer covers both surfaces here and the client needs no router.refresh().
 */
function revalidateStoreFile() {
  revalidatePath("/dashboard/stores", "layout")
  revalidatePath("/m/stores", "layout")
}

function put(form: FormData, key: string, value: number | string | null) {
  form.set(key, value === null ? "" : String(value))
}

export async function saveStoreFile(
  storeId: string,
  edit: StoreFileEdit,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const form = new FormData()
  form.set("name", edit.name)
  form.set("isActive", "true")
  if (edit.address !== null) form.set("address", edit.address)
  if (edit.phone !== null) form.set("phone", edit.phone)
  put(form, "fixedMonthlyRent", edit.fixedMonthlyRent)
  put(form, "fixedMonthlyLabor", edit.fixedMonthlyLabor)
  put(form, "fixedMonthlyTowels", edit.fixedMonthlyTowels)
  put(form, "fixedMonthlyCleaning", edit.fixedMonthlyCleaning)
  // Sent as PERCENTS, the unit the owner typed. `updateStore` parses them
  // with `parseRatePercent` (0..100, or an error) and stores the fraction —
  // one conversion, in one place.
  put(form, "uberCommissionRate", edit.uberCommissionRate)
  put(form, "doordashCommissionRate", edit.doordashCommissionRate)
  put(form, "uberPickupCommissionRate", edit.uberPickupCommissionRate)
  put(form, "doordashPickupCommissionRate", edit.doordashPickupCommissionRate)
  put(form, "grubhubCommissionRate", edit.grubhubCommissionRate)
  put(form, "employerPayrollTaxRate", edit.employerPayrollTaxRate)
  put(form, "cashShortLimit", edit.cashShortLimit)
  // Only when the owner changed it. The nightly model promotes a store from
  // warming_up to ready on its own; always sending the stage the page loaded
  // with would quietly undo that promotion on any unrelated save.
  if (edit.lifecycleStage !== undefined) form.set("lifecycleStage", edit.lifecycleStage)

  const result = await updateStore(storeId, form)
  if ("error" in result && result.error) return { ok: false, error: result.error }
  revalidateStoreFile()
  return { ok: true }
}

/**
 * Create a store. `createStoreSchema` reads name, address and phone — there
 * is no lifecycle in it, so `Store.lifecycleStage` takes its schema default,
 * `pre_open`, and the nightly model skips the store until someone moves it
 * on. The page says that rather than offering a select nothing reads.
 */
export async function createStoreRecord(input: {
  name: string
  address: string
  phone: string
}): Promise<{ ok: true; storeId: string } | { ok: false; error: string }> {
  const form = new FormData()
  form.set("name", input.name)
  if (input.address.trim() !== "") form.set("address", input.address.trim())
  if (input.phone.trim() !== "") form.set("phone", input.phone.trim())

  const result = await createStore(form)
  if ("error" in result && result.error) return { ok: false, error: result.error }
  if (!("store" in result) || !result.store) return { ok: false, error: "no_store_returned" }
  return { ok: true, storeId: result.store.id }
}


/**
 * THE FIXED-EXPENSE LINES, AND WHY THE MANIFEST WAS WRONG ABOUT THEM.
 *
 * `e2e/fidelity/manifest.ts` declared `P.storecosts`' "Add a line" button
 * absent on the ground that "nothing writes `StoreFixedExpense`,
 * `prisma.storeFixedExpense.create` appears nowhere outside the generated
 * client". That was checked and it is not true:
 * `src/app/actions/store/fixed-expense-actions.ts` has owner-gated create,
 * update and delete, all three writing `prisma.storeFixedExpense`, and the
 * editorial store dossier called all three. The allowance is corrected in the
 * same commit as this module.
 *
 * These lines matter more than their size suggests. Each one becomes its own
 * P&L row, so a rent figure nobody can enter is a P&L that is wrong by the
 * rent every month, silently, with no gap on screen to notice.
 *
 * `amount` is stored AS ENTERED in its cadence and converted to a month for
 * display — the adapter's `StoreExpenseLine.monthly` — so a weekly line is
 * kept weekly and the owner's own number is the one that survives.
 */
export async function addFixedExpense(input: {
  storeId: string
  label: string
  amount: number
  frequency: "WEEKLY" | "MONTHLY" | "YEARLY"
}): Promise<{ ok: true } | { ok: false; error: string }> {
  const result = await createStoreFixedExpense(input)
  if ("error" in result) return { ok: false, error: result.error }
  revalidateStoreFile()
  return { ok: true }
}

export async function editFixedExpense(input: {
  id: string
  label: string
  amount: number
  frequency: "WEEKLY" | "MONTHLY" | "YEARLY"
}): Promise<{ ok: true } | { ok: false; error: string }> {
  const result = await updateStoreFixedExpense(input)
  if ("error" in result) return { ok: false, error: result.error }
  revalidateStoreFile()
  return { ok: true }
}

export async function removeFixedExpense(
  id: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const result = await deleteStoreFixedExpense({ id })
  if ("error" in result) return { ok: false, error: result.error }
  revalidateStoreFile()
  return { ok: true }
}

/**
 * Take a store out of the product.
 *
 * `deleteStore` is a SOFT delete — it sets `isActive: false` and touches
 * nothing else — so "delete" and "deactivate" are one operation in this
 * codebase, and the button says the one that is true. `P.storecosts` draws
 * both ("Deactivate this store" and "Delete") and then explains underneath
 * that "deleting a store does not delete its history", which is a description
 * of exactly this behaviour under two names. Shipping two controls for one
 * effect would be the kind of thing the fidelity gate's own note warns
 * against: satisfying the fixture by breaking the rule it exists to protect.
 *
 * The orders, invoices and counts stay. Every loader in the product filters
 * `isActive`, so the store leaves the switcher and the rollups and its history
 * remains queryable — which is what the prototype's callout promises.
 */
export async function deactivateStore(
  storeId: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const result = await deleteStore(storeId)
  if ("error" in result && result.error) return { ok: false, error: result.error }
  return { ok: true }
}


/**
 * THE FOOD-COST TARGET — the line every food-cost chart is drawn against.
 *
 * The store file's own copy has been telling readers this cannot be set here:
 * "The COGS target reads 30% and is not editable here: the update action does
 * not accept targetCogsPct, so a field for it would save nothing." The
 * fidelity manifest says the same thing about `P.storecosts`' "Change target"
 * button.
 *
 * Both are true about `updateStore` and both are wrong about the product.
 * `setStoreTargetCogsPct` is its own owner-gated action, it has existed the
 * whole time, it clamps to 0–100 and rounds to a tenth, and the editorial
 * `target-chip.tsx` called it from the COGS page. Nothing in the Counter
 * rebuild calls it.
 *
 * What that costs, measured: of this account's three stores, only Hollywood
 * has a target at all. Glendale and Van Nuys are both null, so every
 * food-cost chart for them is drawn against nothing — no plan line, and no
 * "over plan" for a page to state — and there has been no way to give them
 * one.
 *
 * Null clears it, which is how an owner says "no plan for this store" rather
 * than "a plan of zero", and the two are very different things to draw.
 */
export async function saveTargetCogsPct(
  storeId: string,
  targetCogsPct: number | null,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const result = await setStoreTargetCogsPct({ storeId, targetCogsPct })
  if ("error" in result) return { ok: false, error: result.error }
  return { ok: true }
}

/**
 * The labor target: the percent of sales the Labor page grades each day and
 * store against. Its own owner-gated action, like the food-cost target above.
 * Null clears it, which means "no target", never "a target of zero".
 */
export async function saveTargetLaborPct(
  storeId: string,
  targetLaborPct: number | null,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const result = await setStoreTargetLaborPct({ storeId, targetLaborPct })
  if ("error" in result) return { ok: false, error: result.error }
  return { ok: true }
}
