// Server-only, not a server action: nothing in the browser calls these, so
// they are plain functions and cannot be invoked from outside the server.
// Browser saves go through `src/lib/counter/actions/`.
import "server-only"
import { getSession } from "@/lib/auth-scope"
import { prisma } from "@/lib/prisma"
import {
  loadStoreInventoryContext,
  runningOnHandFromContext,
  dailyDepletionRateFromContext,
} from "@/lib/inventory/store-inventory-context"
import {
  computeReorderRecommendation,
  type ReorderStatus,
} from "@/lib/inventory/reorder-recommendation"
import { normalizeVendorName } from "@/lib/vendor-normalize"
import type { ConfidenceLevel } from "@/lib/inventory/calibration"

interface SessionUser {
  id: string
  accountId: string
}
interface SessionLike {
  user?: SessionUser | null
}

const DEFAULT_FALLBACK_LEAD_DAYS = 3

interface InventoryDashboardRow {
  ingredientId: string
  ingredientName: string
  category: string
  recipeUnit: string
  onHand: number
  baseAt: Date | null
  ratePerDay: number
  windowDays: number
  daysOfCover: number | null
  status: ReorderStatus
  slackDays: number
  reorderBy: Date | null
  recentVendorNormalized: string | null
  recentVendorRaw: string | null
  leadDays: number
  leadSampleSize: number
  /** True if compute had to skip an unconvertible invoice unit. */
  partial: boolean
  /** Per-(store, ingredient) calibration confidence; LOW when no model state yet. */
  confidenceLevel: ConfidenceLevel
  /** Number of completed counts that have updated the model state. */
  confidenceSampleSize: number
  /** True once the ingredient has graduated out of mandatory weekly counts. */
  isGraduated: boolean
}

interface InventoryDashboardData {
  storeId: string
  storeName: string
  asOf: Date
  rows: InventoryDashboardRow[]
}

type GetInventoryDashboardResult =
  | { ok: true; data: InventoryDashboardData }
  | { ok: false; error: "store_not_in_account" }

export async function getInventoryDashboardData(input: {
  storeId: string
  asOf?: Date
}): Promise<GetInventoryDashboardResult | null> {
  const session = (await getSession()) as SessionLike | null
  const user = session?.user ?? null
  if (!user) return null
  return getInventoryDashboardDataForAccount({ ...input, accountId: user.accountId })
}

/**
 * The same read for a caller that already holds the account — a background
 * job with no signed-in session (the Ask business brief, rebuilt after a
 * sync). `accountId` is the tenancy boundary: the store must belong to it, and
 * every query below is filtered by it or by that verified store.
 */
export async function getInventoryDashboardDataForAccount(input: {
  storeId: string
  accountId: string
  asOf?: Date
}): Promise<GetInventoryDashboardResult> {
  const user = { accountId: input.accountId }

  const store = await prisma.store.findUnique({
    where: { id: input.storeId },
    select: { id: true, name: true, accountId: true },
  })
  if (!store || store.accountId !== user.accountId) {
    return { ok: false, error: "store_not_in_account" }
  }

  const asOf = input.asOf ?? new Date()

  const [ingredients, leadTimeRows, recentLines, modelStates] = await Promise.all([
    prisma.canonicalIngredient.findMany({
      where: { accountId: user.accountId },
      orderBy: [{ category: "asc" }, { name: "asc" }],
      select: {
        id: true,
        name: true,
        category: true,
        recipeUnit: true,
        // Without these four, `runningOnHandFromContext` drops every delivery
        // written in cases — which is nearly all of them. See
        // `convertDelivered` in src/lib/inventory/usage-math.ts.
        caseUnit: true,
        recipeUnitsPerCase: true,
        innerPackUnit: true,
        innerPacksPerCase: true,
      },
    }),
    prisma.vendorLeadTime.findMany({
      where: { accountId: user.accountId },
      select: { vendorNameNormalized: true, medianLeadDays: true, sampleSize: true },
    }),
    prisma.invoiceLineItem.findMany({
      where: {
        invoice: { storeId: input.storeId },
        canonicalIngredientId: { not: null },
      },
      orderBy: { invoice: { invoiceDate: "desc" } },
      select: {
        canonicalIngredientId: true,
        invoice: { select: { vendorName: true } },
      },
    }),
    prisma.ingredientModelState.findMany({
      where: { storeId: input.storeId },
      select: {
        canonicalIngredientId: true,
        confidenceLevel: true,
        sampleSize: true,
        isGraduated: true,
      },
    }),
  ])

  const modelStateByIngredient = new Map(
    modelStates.map((m) => [m.canonicalIngredientId, m]),
  )

  const leadTimeMap = new Map(
    leadTimeRows.map((r) => [
      r.vendorNameNormalized,
      { leadDays: r.medianLeadDays, sampleSize: r.sampleSize },
    ])
  )

  const vendorByIngredient = new Map<string, string>()
  for (const line of recentLines) {
    if (!line.canonicalIngredientId) continue
    if (vendorByIngredient.has(line.canonicalIngredientId)) continue
    vendorByIngredient.set(line.canonicalIngredientId, line.invoice.vendorName)
  }

  // One store-wide prefetch instead of ~10 queries per ingredient. The readers
  // below run the same arithmetic as computeRunningOnHand /
  // computeDailyDepletionRate via the shared helpers in usage-math.ts.
  const inventoryCtx = await loadStoreInventoryContext({
    storeId: input.storeId,
    accountId: user.accountId,
    asOf,
  })

  const rows = ingredients.map((ing): InventoryDashboardRow => {
      const onHandResult = runningOnHandFromContext(inventoryCtx, ing)
      const depletionResult = dailyDepletionRateFromContext(inventoryCtx, ing)

      const onHand = onHandResult?.onHand ?? 0
      const baseAt = onHandResult?.baseAt ?? null
      const ratePerDay = depletionResult?.ratePerDay ?? 0
      const windowDays = depletionResult?.windowDays ?? 0

      const recentVendorRaw = vendorByIngredient.get(ing.id) ?? null
      const recentVendorNormalized = recentVendorRaw
        ? normalizeVendorName(recentVendorRaw)
        : null
      const lead =
        recentVendorNormalized && leadTimeMap.get(recentVendorNormalized)
          ? leadTimeMap.get(recentVendorNormalized)!
          : { leadDays: DEFAULT_FALLBACK_LEAD_DAYS, sampleSize: 0 }

      const reco = computeReorderRecommendation({
        onHand,
        ratePerDay,
        leadDays: lead.leadDays,
        asOf,
      })

      const modelState = modelStateByIngredient.get(ing.id)

      return {
        ingredientId: ing.id,
        ingredientName: ing.name,
        category: ing.category ?? "Uncategorized",
        recipeUnit: ing.recipeUnit ?? "",
        onHand,
        baseAt,
        ratePerDay,
        windowDays,
        daysOfCover: reco.daysOfCover,
        status: reco.status,
        slackDays: reco.slackDays,
        reorderBy: reco.reorderBy,
        recentVendorNormalized,
        recentVendorRaw,
        leadDays: lead.leadDays,
        leadSampleSize: lead.sampleSize,
        partial: onHandResult?.partial ?? false,
        confidenceLevel: (modelState?.confidenceLevel ?? "LOW") as ConfidenceLevel,
        confidenceSampleSize: modelState?.sampleSize ?? 0,
        isGraduated: modelState?.isGraduated ?? false,
      }
  })

  return {
    ok: true,
    data: {
      storeId: store.id,
      storeName: store.name,
      asOf,
      rows,
    },
  }
}
