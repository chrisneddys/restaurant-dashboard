import { Prisma } from "@/generated/prisma/client"
import { packToppingMultiplierSql } from "@/lib/pack-toppings-sql"
import { prisma } from "@/lib/prisma"
import { decodeSaved, encodeSaved } from "@/lib/counter/adapters/ingredient-saved-json"
import { savedRangeRead, savedSpan } from "@/lib/counter/adapters/saved-range-read"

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

/** The saved add-on uses' name in its key. Bump with any change to what is counted. */
const ADD_ON_USES_LOAD = "add-on-uses:v1"

/**
 * `loadAddOnUses`, saved under the range's version. A change to an order or to
 * an add-on's recipe link drops it (`FIGURE_MODELS` in `closed-range.ts`). For
 * a caller that does not already save what it builds from the uses: the Menu
 * hub does, so it calls `loadAddOnUses` itself.
 */
export async function loadSavedAddOnUses(input: {
  accountId: string
  storeIds: string[]
  startDate: Date
  endDate: Date
}): Promise<AddOnUses> {
  const { accountId, storeIds, startDate, endDate } = input
  if (storeIds.length === 0) return { byRecipe: new Map(), unmapped: 0 }
  const saved = await savedRangeRead(
    ADD_ON_USES_LOAD,
    { a: accountId, s: [...storeIds].sort(), r: [startDate.toISOString(), endDate.toISOString()] },
    savedSpan(startDate, endDate),
    async () => {
      const uses = await loadAddOnUses(storeIds, startDate, endDate)
      return encodeSaved({ byRecipe: [...uses.byRecipe], unmapped: uses.unmapped })
    },
  )
  const { byRecipe, unmapped } = decodeSaved<{ byRecipe: Array<[string, number]>; unmapped: number }>(saved)
  return { byRecipe: new Map(byRecipe), unmapped }
}

/** One modifier the register rang that no recipe is mapped to, so food cost counts it as nothing. */
export interface UncostedAddOn {
  /** Null when the register sent no item code: there is nothing to tie a recipe to. */
  skuId: string | null
  name: string
  uses: number
  /** Rung on orders that were not cancelled, one per slider pack: what `sales` is spread over. */
  sold: number
  /** What guests paid for it. Cancelled orders are left out. */
  sales: number
}

const KEPT = Prisma.sql`o."orderStatus" IS DISTINCT FROM 'OFO_STATUS_CANCELED'`

/**
 * Every modifier rung over the range, in one read: uses per mapped recipe, as
 * `loadAddOnUses` counts them, and the unmapped ones by name with what they
 * sold for. A sub-item's price is for one, on one parent: price x quantity x
 * parent quantity adds up to the ticket on every order checked (11,674 of
 * 11,674, prod 2026-12-22).
 */
export async function loadAddOnSales(storeIds: string[], startDate: Date, endDate: Date): Promise<AddOnUses & { uncosted: UncostedAddOn[] }> {
  if (storeIds.length === 0) return { byRecipe: new Map(), unmapped: 0, uncosted: [] }
  const rows = await prisma.$queryRaw<Array<{ recipe_id: string | null; sku: string | null; name: string | null; uses: number; sold: number; sales: number }>>`
    SELECT m."recipeId" AS recipe_id,
           CASE WHEN m."recipeId" IS NULL THEN s."skuId" END AS sku,
           CASE WHEN m."recipeId" IS NULL THEN s."name" END AS name,
           SUM(s."quantity" * i."quantity" * ${PACK_MULTIPLIER})::float AS uses,
           COALESCE(SUM(s."quantity" * i."quantity") FILTER (WHERE ${KEPT}), 0)::float AS sold,
           COALESCE(SUM(s."price" * s."quantity" * i."quantity") FILTER (WHERE ${KEPT}), 0)::float AS sales
    FROM "OtterOrderSubItem" s
    JOIN "OtterOrderItem" i ON i."id" = s."orderItemId"
    JOIN "OtterOrder" o ON o."id" = i."orderId"
    LEFT JOIN "OtterSubItemMapping" m ON m."storeId" = o."storeId" AND m."skuId" = s."skuId"
    WHERE o."storeId" = ANY(${storeIds})
      AND o."referenceTimeLocal" >= ${startDate} AND o."referenceTimeLocal" <= ${endDate}
    GROUP BY 1, 2, 3`
  const byRecipe = new Map<string, number>()
  const loose = new Map<string, UncostedAddOn>()
  let unmapped = 0
  for (const r of rows) {
    if (r.recipe_id) {
      byRecipe.set(r.recipe_id, Number(r.uses))
      continue
    }
    unmapped += Number(r.uses)
    // One code can be sold under two spellings; the busier one names it.
    const name = r.name?.trim() || "Unnamed add-on"
    const key = r.sku ?? `name:${name}`
    const was = loose.get(key)
    loose.set(key, {
      skuId: r.sku,
      name: was && was.uses >= Number(r.uses) ? was.name : name,
      uses: (was?.uses ?? 0) + Number(r.uses),
      sold: (was?.sold ?? 0) + Number(r.sold),
      sales: (was?.sales ?? 0) + Number(r.sales),
    })
  }
  return { byRecipe, unmapped, uncosted: [...loose.values()].sort((a, b) => b.sales - a.sales || b.uses - a.uses || a.name.localeCompare(b.name)) }
}
