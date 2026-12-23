import { cache } from "react"
import { prisma } from "@/lib/prisma"
import { cached } from "@/lib/cache/cached"
import { INVENTORY_TTL, inventoryVersion } from "@/lib/cache/closed-range"
import { caseOf, shownUnit } from "@/lib/counter/shown-unit"
import type { DisplayUnit } from "@/lib/counter/inventory-plain"

/** Picks one ingredient's shown unit; the caller already holds its name and recipe unit. */
export type UnitOf = (item: { id: string; name: string; recipeUnit: string }) => DisplayUnit

/** One ingredient's shown unit, and the box it is bought in (null when no box has a size). */
export type PackOf = (item: { id: string; name: string; recipeUnit: string }) => { unit: DisplayUnit; box: DisplayUnit | null }

/** The saved layers' name in their key. Bump with any change to the rows. */
export const SHOWN_LAYERS_LOAD = "shown-layers:v1"

/** Each ingredient's stored count layers. */
type LayerRows = Array<[ingredientId: string, layers: unknown[]]>

async function readLayers(accountId: string, db: Pick<typeof prisma, "countItem">): Promise<LayerRows> {
  const rows = await db.countItem.findMany({
    where: { accountId, canonicalIngredient: { accountId } },
    orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
    select: { canonicalIngredientId: true, layers: true, active: true },
  })
  const active = new Set(rows.filter((r) => r.active).map((r) => r.canonicalIngredientId))
  const layers = new Map<string, unknown[]>()
  for (const r of rows) {
    if (!r.active && active.has(r.canonicalIngredientId)) continue
    layers.set(r.canonicalIngredientId, [...(layers.get(r.canonicalIngredientId) ?? []), r.layers])
  }
  return [...layers]
}

/**
 * The account's count layers by ingredient. One query over the count list
 * (about 80 short rows), once per request and saved under the inventory
 * version, which every `CountItem` write moves. Items off the weekly list
 * still carry sizes, so inactive rows are read too; an item's active rows win.
 */
const loadLayers = cache(async (accountId: string, db: Pick<typeof prisma, "countItem">): Promise<Map<string, unknown[]>> => {
  let version: string | null
  try {
    version = await inventoryVersion()
  } catch (err) {
    console.error("[cache] inventory version read failed", err)
    version = null
  }
  const rows =
    version === null
      ? await readLayers(accountId, db)
      : await cached(`counter:${SHOWN_LAYERS_LOAD}:${accountId}:${version}`, INVENTORY_TTL, [], () => readLayers(accountId, db))
  return new Map(rows)
})

/** The account's ingredients as a function to the unit each is shown in. */
export const loadShownUnits = cache(async (accountId: string, db: Pick<typeof prisma, "countItem"> = prisma): Promise<UnitOf> => {
  const layers = await loadLayers(accountId, db)
  return (item) => shownUnit({ name: item.name, recipeUnit: item.recipeUnit, layers: layers.get(item.id) ?? [] })
})

/** The same rows, with the box beside the unit: "8 cases" for what came in. */
export const loadPacks = cache(async (accountId: string, db: Pick<typeof prisma, "countItem"> = prisma): Promise<PackOf> => {
  const layers = await loadLayers(accountId, db)
  return (item) => {
    const own = { name: item.name, recipeUnit: item.recipeUnit, layers: layers.get(item.id) ?? [] }
    return { unit: shownUnit(own), box: caseOf(own) }
  }
})
