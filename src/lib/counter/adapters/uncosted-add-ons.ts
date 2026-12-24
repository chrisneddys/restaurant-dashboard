import { noRecipeWords } from "@/lib/counter/page-words"
import { getAccountStores } from "@/lib/account-stores"
import { todayLA, addDays, dayToDb } from "@/lib/checks/time"
import { addOnsOf, isAddOn } from "@/lib/counter/add-ons"
import { loadAddOnSales } from "@/lib/counter/adapters/add-on-uses"
import { loadAddOnRecipes } from "@/lib/counter/adapters/menu-hub-reads"
import { classify, guardSection, lazy, type StreamedSections } from "@/lib/counter/adapters/types"
import { count, money, plural } from "@/lib/counter/format"
import type { SectionData } from "@/lib/counter/section-data"

/** Add-ons food cost counts as nothing: rung with no recipe, or with a recipe that has no price. Last 30 days. */

export const ADD_ON_DAYS = 30

export type UncostedRow = { key: string; skuId: string | null; name: string; uses: string; sub: string; sales: string }
export type UncostedAddOnsData = {
  sentence: string
  need: number
  sales: string
  rows: UncostedRow[]
  /** Have a recipe, but it is still empty or an ingredient on it has no price. */
  unpriced: Array<{ key: string; name: string; sub: string; href: string }>
  /** Recipes an add-on can be tied to, by name. */
  recipes: Array<{ id: string; name: string }>
  costed: number
}
export type UncostedAddOnsSections = { addOns: SectionData<UncostedAddOnsData> }

export function uncostedSentence(a: { need: number; unpriced: number; sales: number }): string {
  if (a.need === 0 && a.unpriced === 0) return `Every add-on sold in the last ${ADD_ON_DAYS} days has a cost.`
  if (a.need === 0) return `Every add-on has a recipe, but ${plural(a.unpriced, "recipe")} ${a.unpriced === 1 ? "is" : "are"} empty or missing a price.`
  const sold = a.sales > 0 ? ` ${a.need === 1 ? "It" : "They"} sold ${money(a.sales, { cents: a.sales < 100 })} in the last ${ADD_ON_DAYS} days.` : " Guests aren’t charged for " + (a.need === 1 ? "it." : "them.")
  return `${noRecipeWords(a.need, "add-on")}, so ${a.need === 1 ? "its" : "their"} food cost isn't counted.${sold}`
}

export function getUncostedAddOnsSectionPromises(input: { accountId: string; storeId: string | null; now: Date }): StreamedSections<UncostedAddOnsSections> {
  return {
    addOns: lazy(() =>
      guardSection(
        classify(async (): Promise<UncostedAddOnsData> => {
          const today = todayLA(input.now)
          const from = dayToDb(addDays(today, -ADD_ON_DAYS))
          const to = new Date(dayToDb(today).getTime() - 1)
          const ids = (await getAccountStores(input.accountId)).filter((s) => input.storeId === null || s.id === input.storeId).map((s) => s.id)
          const sales = loadAddOnSales(ids, from, to)
          const [sold, all] = await Promise.all([sales, loadAddOnRecipes(input.accountId, ids, from, to, sales)])
          const rows = addOnsOf({ ...all, booked: 0, rangeLabel: "" }).rows.filter((r) => r.uses > 0)
          const unpriced = rows.filter((r) => r.kind === "missing")
          const empty = new Set(all.recipes.filter((r) => r.blank).map((r) => r.id))
          const total = sold.uncosted.reduce((t, u) => t + u.sales, 0)
          return {
            sentence: uncostedSentence({ need: sold.uncosted.length, unpriced: unpriced.length, sales: total }),
            need: sold.uncosted.length,
            sales: money(total, { cents: total < 100 }),
            rows: sold.uncosted.map((u) => ({
              key: u.skuId ?? `name:${u.name}`,
              skuId: u.skuId,
              name: u.name,
              uses: count(Math.round(u.uses)),
              sub: u.sales > 0 ? `${money(u.sales / u.sold, { cents: true })} each, ${money(u.sales, { cents: true })} sold` : "No charge to the guest",
              sales: money(u.sales, { cents: true }),
            })),
            unpriced: unpriced.map((r) => ({ key: r.key, name: r.name, sub: empty.has(r.key) ? `${r.detail}. The recipe is still empty` : r.detail, href: r.href })),
            recipes: all.recipes
              .filter((r) => isAddOn(r.category, r.uses))
              .map((r) => ({ id: r.id, name: r.name }))
              .sort((a, b) => a.name.localeCompare(b.name)),
            costed: rows.length - unpriced.length,
          }
        }, { retryAction: "addOns.uncosted" }),
        "addOns.uncosted",
      ),
    ),
  }
}
