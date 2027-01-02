import { convertQty, type IngredientPack } from "@/lib/inventory/usage-math"

/**
 * House sauce is one item on the inventory list: bags, bottles and filled
 * cups. The stores fill the cups from the bags (owner, 2026-12-28), so sauce
 * in a cup is the same sauce. Ready-filled cups are still bought now and
 * then, on their own invoice item at their own price. They stay their own
 * ingredient, so a case of cups never sets the price of a bag, but what they
 * hold counts as house sauce that came in.
 *
 * It applies only while the bought item is NOT on the inventory list itself:
 * an item that is entered separately keeps its own bills.
 */
const FILLED: ReadonlyArray<{ bought: RegExp; into: RegExp; holds: number; unit: string }> = [
  { bought: /house sauce cup/i, into: /house sauce(?!.*cup)/i, holds: 1.5, unit: "oz" },
]

/** A bought item whose bills count toward another item: one of it holds `per` of that item's unit. */
export type BoughtAs = { ingredientId: string; per: number; unit: string; pack: IngredientPack }

/** Bought ingredient id to the listed item it fills. Pure. */
export function boughtAsOf(
  listed: ReadonlyArray<{ ingredientId: string; rawName: string; unit: string }>,
  candidates: ReadonlyArray<IngredientPack & { id: string; name: string; recipeUnit: string | null }>,
): Map<string, BoughtAs> {
  const out = new Map<string, BoughtAs>()
  const onList = new Set(listed.map((i) => i.ingredientId))
  for (const c of candidates) {
    if (!c.recipeUnit || onList.has(c.id)) continue
    const rule = FILLED.find((r) => r.bought.test(c.name))
    const into = rule && listed.find((i) => rule.into.test(i.rawName))
    const per = into ? convertQty(rule.holds, rule.unit, into.unit) : null
    if (into && per !== null) out.set(c.id, { ingredientId: into.ingredientId, per, unit: c.recipeUnit, pack: c })
  }
  return out
}
