import type { Prisma } from "@/generated/prisma/client"
import { bustTags } from "@/lib/cache/cached"
import { alertsCacheTag } from "@/lib/alerts/cache-tag"
import { layersFor } from "@/lib/counter/count-layers"
import { plainName } from "@/lib/counter/plain-names"
import { prisma } from "@/lib/prisma"
import { farFromLast, type Far } from "./count-far"
import type { CrewStore } from "./crew"
import { shortStoreName } from "./names"
import { levelSeverity, readSupplyMeta, supplyTitle, type SupplyMeta } from "./supply-words"
import { dayLabel, dayToDb, todayLA } from "./time"

/** The two things the crew's inventory asks the server about one item, beside saving it. */

const DAY_MS = 86_400_000

/** One item's own numbers on a count line: the line can hold a second place the ingredient is kept in. */
function numbersOf(breakdown: unknown, itemId: string): number[] | null {
  const v = breakdown && typeof breakdown === "object" ? (breakdown as Record<string, unknown>)[itemId] : null
  return Array.isArray(v) && v.every((n) => typeof n === "number") ? v : null
}

/**
 * Whether what is saved for an item on the open count is far from last time.
 * The answer is one word, "less" or "more": the count stays blind. It is read
 * from the saved number and never from one sent in, so finding out takes a
 * save. Three reads, side by side.
 */
export async function farOnCount(store: CrewStore, countId: string, itemId: string, now = new Date()): Promise<Far | null> {
  const ours = { storeId: store.id, store: { accountId: store.accountId } }
  const canonicalIngredient = { accountId: store.accountId, countItems: { some: { id: itemId } } }
  const [item, line, last] = await Promise.all([
    prisma.countItem.findFirst({ where: { id: itemId, accountId: store.accountId, active: true }, select: { layers: true, canonicalIngredient: { select: { recipeUnit: true } } } }),
    prisma.stockCountLine.findFirst({ where: { canonicalIngredient, stockCount: { ...ours, id: countId, status: "IN_PROGRESS" } }, select: { breakdown: true } }),
    prisma.stockCountLine.findFirst({
      where: { canonicalIngredient, stockCount: { ...ours, status: "COMPLETED", countedAt: { gte: new Date(now.getTime() - 90 * DAY_MS) } } },
      orderBy: { stockCount: { countedAt: "desc" } },
      select: { breakdown: true },
    }),
  ])
  const unit = item?.canonicalIngredient.recipeUnit
  const saved = numbersOf(line?.breakdown, itemId)
  return item && unit && saved ? farFromLast(layersFor(item.layers, unit), saved, numbersOf(last?.breakdown, itemId)) : null
}

/**
 * "Ask for more" after None left: the item goes on the owner's "Crew say you
 * need", the same one alert per store and thing that a crew message makes
 * (`supply-note.ts`, whose keys these are). Nothing has to be read from words
 * here, so no model is asked. False when the item is not on the list.
 */
export async function askForMore(store: CrewStore, crewName: string, itemId: string, now = new Date()): Promise<boolean> {
  const item = await prisma.countItem.findFirst({
    where: { id: itemId, accountId: store.accountId, active: true },
    select: { canonicalIngredientId: true, canonicalIngredient: { select: { name: true } } },
  })
  if (!item) return false
  const day = todayLA(now)
  const key = `CREW_SUPPLY:${store.id}:${item.canonicalIngredientId}:`
  const open = await prisma.alert.findFirst({
    where: { storeId: store.id, store: { accountId: store.accountId }, status: "OPEN", dedupeKey: { startsWith: key } },
    select: { id: true, metadata: true },
  })
  const was = readSupplyMeta(open?.metadata)
  const name = plainName(item.canonicalIngredient.name)
  const data = {
    // The day moves with it, so it is as new as the asking.
    dedupeKey: `${key}${day}`,
    severity: levelSeverity("out"),
    title: supplyTitle(name, "out", shortStoreName(store.name)),
    body: `${crewName} asked for more during inventory, ${dayLabel(day)}.`,
    metadata: {
      kind: "crew-supply", name, level: "out", by: crewName, quote: "None left. Asked for more during inventory.", at: now.toISOString(), sources: was?.sources ?? [],
    } satisfies SupplyMeta satisfies Prisma.InputJsonObject,
    occurredOn: dayToDb(day),
    detectedAt: now,
  }
  if (open) await prisma.alert.updateMany({ where: { id: open.id, status: "OPEN", store: { accountId: store.accountId } }, data })
  // One the owner closed today stays closed: they know.
  else await prisma.alert.createMany({ data: [{ storeId: store.id, source: "STORE_CHECK", target: "INGREDIENT", targetId: item.canonicalIngredientId, ...data }], skipDuplicates: true })
  await bustTags([alertsCacheTag(store.accountId)])
  return true
}
