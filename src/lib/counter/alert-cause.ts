import { isSupplyAlert, SUPPLIES_HREF } from "@/lib/checks/supply-words"
import { checkDayHref, menuItemHref, pageAtHref, storeDayHref } from "@/lib/counter/links"

/** What an alert is about, as far as finding its page needs. */
export interface AlertAbout {
  storeId: string
  source?: string
  target: string
  targetId?: string | null
  occurredOn: Date
  metadata?: unknown
}

export type AlertCause = { label: string; href: string }

/** `metadata` as the store-check writers save it (missed-alerts, pin-guard, forgot-pin). */
function checkFacts(metadata: unknown): { kind?: string; checks: string[] } {
  if (typeof metadata !== "object" || metadata === null) return { checks: [] }
  const m = metadata as { kind?: unknown; checks?: unknown }
  return {
    kind: typeof m.kind === "string" ? m.kind : undefined,
    checks: Array.isArray(m.checks)
      ? m.checks.flatMap((c: { kind?: unknown } | null) => (typeof c?.kind === "string" ? [c.kind] : []))
      : [],
  }
}

/**
 * The page where the thing itself is: the store's day, the item at that store
 * on that day, or the check. Null for a kind with no page of its own, so no
 * button is drawn that would open a general list.
 */
export function alertCause(a: AlertAbout): AlertCause | null {
  const day = a.occurredOn.toISOString().slice(0, 10)
  if (isSupplyAlert(a)) return { label: "See what's needed", href: pageAtHref(SUPPLIES_HREF, { storeId: a.storeId }) }
  if (a.target === "STORE_CHECK") {
    const { kind, checks } = checkFacts(a.metadata)
    if (kind === "pin-forgot") return { label: "Open crew and PINs", href: pageAtHref("/dashboard/checks/crew", { storeId: a.storeId }) }
    if (kind === "pin-guessing") return { label: "Open poster links", href: pageAtHref("/dashboard/checks/posters", { storeId: a.storeId }) }
    return { label: "Open the check", href: checkDayHref({ storeId: a.storeId, day, kind: checks.length === 1 ? checks[0] : undefined }) }
  }
  if (a.target === "MENU_ITEM") {
    const name = a.targetId?.trim()
    return name
      ? { label: "Open the item", href: pageAtHref(menuItemHref(name), { storeId: a.storeId, from: day, to: day }) }
      : null
  }
  if (a.target === "REVENUE" || a.target === "LABOR" || a.target === "REFUNDS") {
    return { label: "Open the day", href: storeDayHref(a.storeId, day) }
  }
  return null
}
