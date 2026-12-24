import { prisma } from "@/lib/prisma"
import { anomalyHorizon } from "@/lib/anomaly-window"
import { shortStoreName } from "@/lib/checks/names"
import { readSupplyMeta, type SupplyRow } from "@/lib/checks/supply-words"
import { clock, weekdayDay } from "@/lib/counter/when"

const RANK = { out: 0, missing: 1, low: 2 } as const

/**
 * What crew say the stores are out of, missing or low on, still open. The same
 * rows Needs you lists (`supply-words.ts`), so closing one closes it on both.
 * One small read (and one more for the items' pictures when there are any), never saved: a flag is worth seeing the moment it is written.
 */
export async function loadCrewSupplies(accountId: string, storeId?: string): Promise<SupplyRow[]> {
  const rows = await prisma.alert.findMany({
    where: {
      store: { accountId, isActive: true },
      ...(storeId ? { storeId } : {}),
      source: "STORE_CHECK",
      target: "INGREDIENT",
      status: "OPEN",
      occurredOn: { gte: anomalyHorizon() },
    },
    orderBy: { detectedAt: "desc" },
    select: { id: true, storeId: true, targetId: true, metadata: true, detectedAt: true, store: { select: { name: true } } },
  })
  const ids = [...new Set(rows.flatMap((r) => (r.targetId ? [r.targetId] : [])))]
  const items = ids.length
    ? await prisma.canonicalIngredient.findMany({ where: { id: { in: ids }, accountId }, select: { id: true, name: true, photoBlobPathname: true } })
    : []
  const itemOf = new Map(items.map((i) => [i.id, i]))
  return rows
    .flatMap((r) => {
      const m = readSupplyMeta(r.metadata)
      if (!m) return []
      const item = r.targetId ? itemOf.get(r.targetId) : undefined
      return [{
        alertId: r.id,
        storeId: r.storeId,
        store: shortStoreName(r.store.name),
        ingredientId: item?.id ?? null,
        name: m.name,
        rawName: item?.name ?? m.name,
        hasPhoto: item?.photoBlobPathname != null,
        level: m.level,
        by: m.by,
        quote: m.quote,
        when: `${weekdayDay(r.detectedAt)}, ${clock(r.detectedAt)}`,
      }]
    })
    .sort((a, b) => RANK[a.level] - RANK[b.level])
}
