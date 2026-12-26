import { businessDay } from "@/lib/counter/business-date"
import { menuItemHref, pageAtHref } from "@/lib/counter/links"

/** How far back a dish still counts as one you sell. */
export const DISH_DAYS = 60

/**
 * A dish found by name alone, opened on every day that could have found it.
 * The dish page shows what sold in its dates and has nothing to show for a day
 * without a sale, so the plain address (yesterday) can miss a dish that sold
 * last week.
 */
export function recentDishHref(name: string, now = new Date()): string {
  const to = businessDay(now)
  const from = new Date(Date.parse(`${to}T00:00:00Z`) - DISH_DAYS * 86_400_000).toISOString().slice(0, 10)
  return pageAtHref(menuItemHref(name), { from, to })
}
