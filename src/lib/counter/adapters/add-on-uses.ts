import { Prisma } from "@/generated/prisma/client"
import { packToppingMultiplierSql } from "@/lib/pack-toppings"
import { prisma } from "@/lib/prisma"

export interface AddOnUses {
  /** Uses per mapped recipe id over the range. */
  byRecipe: Map<string, number>
  /** Uses rung on modifiers no recipe is mapped to, costed at nothing by COGS. */
  unmapped: number
}

/**
 * How often each modifier recipe was rung over the range. Joined on (store,
 * SKU), the same key the COGS materializer prices modifiers by, and counted
 * the same way: a topping on a delivery pack is one use per slider
 * (`pack-toppings.ts`). Measured on prod 2026-12-06, 30 days of three stores:
 * 296 ms before the pack rule, 383 ms with it.
 */
const PACK_MULTIPLIER = packToppingMultiplierSql({
  parentName: Prisma.sql`i."name"`,
  subName: Prisma.sql`s."name"`,
  subHeader: Prisma.sql`s."subHeader"`,
})

export async function loadAddOnUses(
  storeIds: string[],
  startDate: Date,
  endDate: Date,
): Promise<AddOnUses> {
  if (storeIds.length === 0) return { byRecipe: new Map(), unmapped: 0 }
  const rows = await prisma.$queryRaw<Array<{ recipe_id: string | null; uses: number }>>`
    SELECT m."recipeId" AS recipe_id, SUM(s."quantity" * i."quantity" * ${PACK_MULTIPLIER})::float AS uses
    FROM "OtterOrderSubItem" s
    JOIN "OtterOrderItem" i ON i."id" = s."orderItemId"
    JOIN "OtterOrder" o ON o."id" = i."orderId"
    LEFT JOIN "OtterSubItemMapping" m ON m."storeId" = o."storeId" AND m."skuId" = s."skuId"
    WHERE o."storeId" = ANY(${storeIds})
      AND o."referenceTimeLocal" >= ${startDate} AND o."referenceTimeLocal" <= ${endDate}
    GROUP BY 1`
  const byRecipe = new Map<string, number>()
  let unmapped = 0
  for (const r of rows) {
    if (r.recipe_id) byRecipe.set(r.recipe_id, Number(r.uses))
    else unmapped += Number(r.uses)
  }
  return { byRecipe, unmapped }
}
