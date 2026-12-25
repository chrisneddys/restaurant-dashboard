import { shortStoreName } from "./names"
import { prisma } from "@/lib/prisma"
import { countItems } from "@/lib/counter/adapters/count"
import { STALE_OPEN_DAYS, weekCounts, weekDoneView, weekTargetOf } from "@/lib/inventory/count-core"
import { readChanges } from "@/lib/inventory/count-changes"
import { areaLabel, layersFor, valuesFit } from "@/lib/counter/count-layers"
import { countBoxes, countName, countPhoto, type CrewCountItem, type CrewCountView } from "./count-view"
import { COUNT_PASS_KIND, readCrewPass } from "./crew-session"
import { shortName } from "./data"
import type { CrewStore } from "./crew"

/**
 * The inventory count a crew member does with their PIN, at
 * `/checks/<code>/count`. The owner switches a person on (`canCount`); that
 * person's PIN then buys a crew pass of kind `COUNT_PASS_KIND` for this store,
 * and the count routes accept that pass and nothing else.
 *
 * The count is blind: what goes to the phone is the item, its picture and the
 * boxes to fill in. No expected amount, no last count, no cost and no totals
 * in recipe units, so there is no number to copy.
 */
export { COUNT_PASS_KIND }
export { countName, countPhoto, type CrewCountView } from "./count-view"

type CountCrew = { id: string; name: string; firstName: string }

/** The person a pass names, if it is a count pass for this store and they may still count. */
export async function countCrewFromPass(store: CrewStore, token: string): Promise<CountCrew | null> {
  const pass = readCrewPass(token)
  if (!pass || pass.storeId !== store.id || pass.kind !== COUNT_PASS_KIND) return null
  const crew = await prisma.crewMember.findFirst({
    where: { id: pass.crewMemberId, storeId: store.id, active: true, canCount: true, store: { accountId: store.accountId } },
    select: { id: true, firstName: true, lastName: true },
  })
  if (!crew) return null
  return { id: crew.id, name: shortName(crew.firstName, crew.lastName), firstName: crew.firstName }
}

/** Whether crew do the inventory at this store: it has a list, and someone here is switched on for it. Two reads, side by side. */
export async function crewDoesInventory(store: CrewStore): Promise<boolean> {
  const [who, item] = await Promise.all([
    prisma.crewMember.findFirst({ where: { storeId: store.id, active: true, canCount: true, store: { accountId: store.accountId } }, select: { id: true } }),
    prisma.countItem.findFirst({ where: { accountId: store.accountId, active: true }, select: { id: true } }),
  ])
  return Boolean(who && item)
}

const DAY_MS = 86_400_000

/** The blind count list for a store, with whatever is already saved on its open count. */
export async function loadCrewCount(store: CrewStore): Promise<CrewCountView> {
  const now = new Date()
  const cutoff = new Date(now.getTime() - STALE_OPEN_DAYS * DAY_MS)
  const [items, open, weeks] = await Promise.all([
    countItems(store.accountId),
    prisma.stockCount.findFirst({
      where: { storeId: store.id, store: { accountId: store.accountId }, status: "IN_PROGRESS", startedAt: { gte: cutoff } },
      orderBy: { startedAt: "desc" },
      select: { id: true, countedAt: true, lines: { select: { breakdown: true } } },
    }),
    weekCounts({ accountId: store.accountId, storeId: store.id }, prisma, now),
  ])
  // Which week the count is for (a late Monday count fills in last week), and
  // that week's finished count if it is in.
  const { done, view: week } = weekTargetOf(weeks, now, { openCountedAt: open?.countedAt ?? null })
  // Once the week's count is sent, what it holds is what the phone shows, so
  // an item on it can still be changed. One more read, only then. The count
  // was found through the account and the store just above.
  const lines = done
    ? await prisma.stockCountLine.findMany({ where: { stockCountId: done.id }, select: { breakdown: true } })
    : (open?.lines ?? [])
  const typed = new Map<string, number[]>()
  const changed = new Set<string>()
  const asSent = new Map<string, number[] | null>()
  for (const line of lines) {
    const b = line.breakdown
    if (!b || typeof b !== "object" || Array.isArray(b)) continue
    for (const [itemId, vals] of Object.entries(b as Record<string, unknown>)) {
      if (Array.isArray(vals)) typed.set(itemId, vals.map((n) => (typeof n === "number" ? n : 0)))
    }
    for (const c of readChanges(b)) {
      changed.add(c.item)
      // Oldest first: the first change of an item holds its numbers as sent.
      if (!asSent.has(c.item)) asSent.set(c.item, c.from)
    }
  }
  return {
    storeName: shortStoreName(store.name),
    weekDone: done ? { ...weekDoneView(done), countId: done.id } : null,
    week,
    // With the week's count in, a count still open from before is not offered.
    countId: done ? null : (open?.id ?? null),
    items: items.flatMap((it): CrewCountItem[] => {
      const unit = it.canonicalIngredient.recipeUnit
      if (!unit) return []
      const layers = layersFor(it.layers, unit)
      const values = typed.get(it.id)
      return [{
        id: it.id,
        name: countName(it.canonicalIngredient.name),
        area: it.area,
        areaLabel: areaLabel(it.area),
        photo: countPhoto(it.canonicalIngredient.name),
        boxes: countBoxes(layers),
        values: valuesFit(layers, values) ? values : null,
        ...(changed.has(it.id) ? { changed: true, sent: valuesFit(layers, asSent.get(it.id)) ? (asSent.get(it.id) ?? null) : null } : {}),
      }]
    }),
  }
}
