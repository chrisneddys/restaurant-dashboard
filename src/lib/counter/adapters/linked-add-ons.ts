import { prisma } from "@/lib/prisma"

/**
 * Which of the menu's add-on names food cost can price. A recipe is tied to
 * the register's item CODE (`OtterSubItemMapping.skuId`), and the name on that
 * row is only the last one seen, so an add-on renamed on the menu, or sold
 * under two spellings, still has its recipe. Matching on the name alone called
 * six costed add-ons "no recipe" (prod 2026-12-25) while the Add-ons page,
 * which goes by code, did not.
 *
 * The second read runs only for names no mapping carries: about 100 ms on
 * prod, over every order line, so an add-on that last sold a while ago counts.
 */
export async function linkedAddOnNames(
  mapped: ReadonlyArray<{ skuId: string; otterSubItemName: string }>,
  names: readonly string[],
): Promise<string[]> {
  const known = new Set(mapped.map((m) => m.otterSubItemName))
  const rest = names.filter((n) => !known.has(n))
  if (rest.length === 0 || mapped.length === 0) return [...known]
  const codes = [...new Set(mapped.map((m) => m.skuId))]
  const rows = await prisma.$queryRaw<Array<{ name: string }>>`
    SELECT DISTINCT s."name" AS name
    FROM "OtterOrderSubItem" s
    WHERE s."name" = ANY(${rest}) AND s."skuId" = ANY(${codes})`
  return [...known, ...rows.map((r) => r.name)]
}
