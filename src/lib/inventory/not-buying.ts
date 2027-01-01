import { prisma } from "@/lib/prisma"
import type { Prisma } from "@/generated/prisma/client"
import { plainName } from "@/lib/counter/plain-names"

/**
 * "Not buying for now" (#582): what a store has stopped buying on purpose, set
 * on Items & sizes. Read by everything that would otherwise ask for the item:
 * the missing-bill reminder, To order, what runs out this week, crew supply
 * alerts and the crew's prep tasks.
 */
export type IsNotBuying = {
  (storeId: string, ingredientId: string): boolean
  /** Every paused item at one store, as an owner says it. */
  names: (storeId: string) => string[]
}

/** Pass the account, its own stores, or both. One small read. */
export async function loadNotBuying(where: { accountId: string; storeIds?: string[] } | { accountId?: undefined; storeIds: string[] }): Promise<IsNotBuying> {
  const rows = await prisma.notBuying.findMany({
    where: {
      ...(where.accountId ? { store: { accountId: where.accountId } } : {}),
      ...(where.storeIds ? { storeId: { in: where.storeIds } } : {}),
    },
    select: { storeId: true, canonicalIngredientId: true, canonicalIngredient: { select: { name: true } } },
  })
  const on = new Set(rows.map((r) => `${r.storeId}|${r.canonicalIngredientId}`))
  return Object.assign((storeId: string, ingredientId: string) => on.has(`${storeId}|${ingredientId}`), {
    names: (storeId: string) => [...new Set(rows.filter((r) => r.storeId === storeId).map((r) => plainName(r.canonicalIngredient.name)))],
  })
}

type Item = { id: string; name: string; category: string | null; recipeUnit: string | null }

/**
 * The item and its twins: the same thing on file once per vendor. The same
 * everyday name is not enough ("Tomatoes" is also what tomato paste reads as),
 * so the category and the unit have to agree too.
 */
export function sameItem(item: Item, all: readonly Item[]): string[] {
  const key = (i: Item) => `${plainName(i.name).toLowerCase()}|${i.category?.toLowerCase() ?? ""}|${i.recipeUnit ?? ""}`
  return [...new Set([item.id, ...all.filter((i) => key(i) === key(item)).map((i) => i.id)])]
}

/** One ingredient merged into another: a store not buying the first is not buying the second. */
export async function moveNotBuying(tx: Pick<Prisma.TransactionClient, "notBuying">, sourceId: string, targetId: string): Promise<void> {
  const rows = await tx.notBuying.findMany({ where: { canonicalIngredientId: sourceId }, select: { storeId: true, since: true } })
  if (rows.length > 0) await tx.notBuying.createMany({ data: rows.map((r) => ({ ...r, canonicalIngredientId: targetId })), skipDuplicates: true })
}
