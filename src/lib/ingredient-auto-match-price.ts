// The price half of the auto-match safety gate: a link the ladder chose by
// name is still held when it would put a price on the item that the item has
// never seen. The rule is the Matcher's own (`classifyCandidate`, HELD_PCT):
// the line's price per unit more than 40% away from the item's usual, or the
// group's own invoices disagreeing with each other by that much, almost
// always means a pack size was read wrong (a case of 1,000 cups read as
// 1,260; a ketchup pouch read as 6x67 lb). Linking that would book a false
// cost, so it waits for a person instead.
//
// Exact-name links (L1) are not checked: they are the owner's own spellings,
// and the sync's pack-shape rules already look at those lines.
//
// Two queries for the whole batch (the items' linked lines in the price
// window, and the batch's own lines), never one per group.

import { prisma } from "@/lib/prisma"
import { priceMoveWindows } from "@/lib/counter/price-move"
import {
  PACK_UNIT,
  classifyCandidate,
  itemUnit,
  readingsOf,
  usualPrice,
  type MatcherLine,
} from "@/lib/counter/matcher"
import type { ResolvedGroup } from "@/lib/ingredient-auto-match-core"
import { packNeedsPerson } from "@/lib/sku-conversion"
import { LINE_SELECT } from "@/lib/matcher-load"

export type PriceHold = { resolved: ResolvedGroup; problem: string }

/**
 * Splits the ladder's links into those whose price agrees with the item
 * (kept) and those that would book a price the item has never seen (held).
 * A link that cannot be priced at all (no unit, or the item is bought by the
 * case) is kept: the name checks already passed, and there is no price to
 * contradict them.
 */
export async function holdPriceJumps(input: {
  accountId: string
  resolved: ResolvedGroup[]
  today?: Date
}): Promise<{ kept: ResolvedGroup[]; held: PriceHold[] }> {
  const { accountId, resolved } = input
  const checked = resolved.filter((r) => r.layer !== "auto-exact")
  if (checked.length === 0) return { kept: resolved, held: [] }

  const { day, since, volumeSince } = priceMoveWindows(input.today ?? new Date())
  const itemIds = [...new Set(checked.map((r) => r.canonicalIngredientId))]
  const lineIds = checked.flatMap((r) => r.group.lineItemIds)

  const [items, linked, own] = await Promise.all([
    prisma.canonicalIngredient.findMany({
      where: { id: { in: itemIds }, accountId },
      select: {
        id: true,
        name: true,
        category: true,
        recipeUnit: true,
        skuMatches: { orderBy: [{ confirmedAt: "desc" }, { id: "desc" }], select: { conversionFactor: true, fromUnit: true, toUnit: true } },
      },
    }),
    prisma.invoiceLineItem.findMany({
      where: {
        canonicalIngredientId: { in: itemIds },
        quantity: { not: 0 },
        // A refused copy never sets the usual price.
        invoice: { accountId, status: { not: "REJECTED" }, invoiceDate: { gte: since, lte: day } },
      },
      select: LINE_SELECT,
    }),
    prisma.invoiceLineItem.findMany({
      where: { id: { in: lineIds }, quantity: { not: 0 }, invoice: { accountId } },
      select: LINE_SELECT,
    }),
  ])

  const itemById = new Map(items.map((i) => [i.id, i]))
  const linkedByItem = new Map<string, MatcherLine[]>()
  for (const l of linked) {
    if (!l.canonicalIngredientId) continue
    const list = linkedByItem.get(l.canonicalIngredientId) ?? []
    list.push(l)
    linkedByItem.set(l.canonicalIngredientId, list)
  }
  const ownById = new Map<string, MatcherLine>(own.map((l) => [l.id, l]))

  const kept: ResolvedGroup[] = resolved.filter((r) => r.layer === "auto-exact")
  const held: PriceHold[] = []
  for (const r of checked) {
    const item = itemById.get(r.canonicalIngredientId)
    // An item outside this account never links; leave it for a person.
    if (!item) {
      held.push({ resolved: r, problem: "The item is not on this account." })
      continue
    }
    const matches = item.skuMatches ?? []
    // The newest link that converts anything; a one-to-one link says nothing.
    const m = matches.find((x) => x.conversionFactor !== 1) ?? matches[0]
    const conversion = m ? { conversionFactor: m.conversionFactor, fromUnit: m.fromUnit, toUnit: m.toUnit } : undefined
    const itemLines = linkedByItem.get(item.id) ?? []
    const unit = itemUnit({ id: item.id, name: item.name, category: item.category, recipeUnit: item.recipeUnit, conversion }, itemLines)
    if (unit === null || PACK_UNIT.test(unit)) {
      kept.push(r)
      continue
    }
    const usual = usualPrice(readingsOf(itemLines, unit, conversion), volumeSince)
    const groupLines = r.group.lineItemIds.map((id) => ownById.get(id)).filter((l): l is MatcherLine => l !== undefined)
    const readings = readingsOf(groupLines, unit)
    if (readings.length === 0 && packNeedsPerson(r.group.unit, matches)) {
      held.push({ resolved: r, problem: "This vendor's pack may hold a different count, so someone has to say how many are in it." })
      continue
    }
    const verdict = classifyCandidate({ readings, usual, unit })
    if (verdict.status === "held") held.push({ resolved: r, problem: verdict.problem ?? "Price does not match the item." })
    else kept.push(r)
  }
  return { kept, held }
}
