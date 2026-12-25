import { prisma } from "@/lib/prisma"
import { anchorLineWhere } from "./anchor-line"
import { countDayStamp } from "./count-week"
import { walkRecipeForIngredient } from "./recipe-walk"
import { deliveryMisread, sumDeliveries, unitsSold } from "./usage-math"

export interface RunningOnHandResult {
  asOf: Date
  storeId: string
  ingredientId: string
  ingredientName: string
  recipeUnit: string
  /** Quantity from the most recent COMPLETED count for this (store, ingredient). */
  baseQty: number
  /** When the anchoring count was taken; null if no count exists yet. */
  baseAt: Date | null
  /** Σ invoice deliveries since baseAt (or all-time when baseAt is null), in recipeUnit. */
  deliveriesQty: number
  /** Σ theoretical depletion since baseAt, in recipeUnit. */
  depletionQty: number
  /** Σ inventory adjustments since baseAt, in recipeUnit. Always subtracted. */
  adjustmentsQty: number
  /** baseQty + deliveries − depletion − adjustments. */
  onHand: number
  /** True when at least one invoice line had an un-convertible unit. */
  partial: boolean
}

export async function computeRunningOnHand(input: {
  storeId: string
  ingredientId: string
  asOf?: Date
}): Promise<RunningOnHandResult | null> {
  const asOf = input.asOf ?? new Date()

  const ingredient = await prisma.canonicalIngredient.findUnique({
    where: { id: input.ingredientId },
    select: {
      id: true,
      name: true,
      recipeUnit: true,
      // The pack is the CS -> recipe-unit factor. Without it every delivery on
      // a case-priced invoice is dropped; see `convertDelivered`.
      caseUnit: true,
      recipeUnitsPerCase: true,
      innerPackUnit: true,
      innerPacksPerCase: true,
    },
  })
  if (!ingredient) return null
  const recipeUnit = ingredient.recipeUnit ?? ""

  const lastCount = await prisma.stockCountLine.findFirst({
    where: {
      ...anchorLineWhere,
      canonicalIngredientId: input.ingredientId,
      stockCount: {
        storeId: input.storeId,
        status: "COMPLETED",
        countedAt: { lte: asOf },
      },
    },
    orderBy: { stockCount: { countedAt: "desc" } },
    select: {
      qtyInRecipeUnit: true,
      stockCount: { select: { countedAt: true } },
    },
  })
  const baseQty = lastCount?.qtyInRecipeUnit ?? 0
  const baseAt: Date | null = lastCount?.stockCount?.countedAt ?? null

  const sinceFilter = baseAt ?? new Date(0)
  // Bills and daily sales carry a day, not a time: the days after the count's
  // own, up to the day `asOf` is in (see `last-count.ts`).
  const after = baseAt ? countDayStamp(baseAt) : new Date(0)
  const upTo = countDayStamp(asOf)

  const deliveryLines = await prisma.invoiceLineItem.findMany({
    where: {
      canonicalIngredientId: input.ingredientId,
      invoice: {
        storeId: input.storeId,
        invoiceDate: { gt: after, lte: upTo },
        // Set aside by the owner or the sync: not a delivery, as in `purchases.ts`.
        status: { not: "REJECTED" },
      },
    },
    select: { quantity: true, unit: true, unitPrice: true, extendedPrice: true, invoice: { select: { status: true } } },
  })

  const { deliveriesQty, partial } = sumDeliveries(
    deliveryLines.map((l) => ({ quantity: l.quantity, unit: l.unit, misread: deliveryMisread(l, l.invoice.status) })),
    recipeUnit,
    ingredient,
  )

  const sales = await prisma.otterMenuItem.findMany({
    where: {
      storeId: input.storeId,
      date: { gt: after, lte: upTo },
    },
    select: {
      itemName: true,
      fpQuantitySold: true,
      tpQuantitySold: true,
    },
  })

  const mappings = await prisma.otterItemMapping.findMany({
    where: { storeId: input.storeId },
    select: { otterItemName: true, recipeId: true },
  })
  const recipeByItemName = new Map(mappings.map((m) => [m.otterItemName, m.recipeId]))

  const perServingByRecipe = new Map<string, number>()
  let depletionQty = 0
  for (const s of sales) {
    const recipeId = recipeByItemName.get(s.itemName)
    if (!recipeId) continue
    let perServing = perServingByRecipe.get(recipeId)
    if (perServing === undefined) {
      perServing = await walkRecipeForIngredient(recipeId, input.ingredientId, recipeUnit)
      perServingByRecipe.set(recipeId, perServing)
    }
    depletionQty += perServing * unitsSold(s)
  }

  const adjustments = await prisma.inventoryAdjustment.findMany({
    where: {
      storeId: input.storeId,
      canonicalIngredientId: input.ingredientId,
      occurredAt: { gt: sinceFilter, lte: asOf },
    },
    select: { qty: true },
  })
  const adjustmentsQty = adjustments.reduce((sum, a) => sum + a.qty, 0)

  const onHand = baseQty + deliveriesQty - depletionQty - adjustmentsQty

  return {
    asOf,
    storeId: input.storeId,
    ingredientId: input.ingredientId,
    ingredientName: ingredient.name,
    recipeUnit,
    baseQty,
    baseAt,
    deliveriesQty,
    depletionQty,
    adjustmentsQty,
    onHand,
    partial,
  }
}
