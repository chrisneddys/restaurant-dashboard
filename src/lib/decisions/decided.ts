import type { OpportunityType } from "@/types/growth"

/**
 * Which open opportunities the owner has already answered.
 *
 * An answer is matched on store, type and the generator's exact title. The two
 * risk types carry a percentage in their title that moves every night, so a
 * dismissed risk came back the next morning as if never answered (#493): those
 * are matched on store and type for a week, after which they may be raised
 * again.
 */
const MOVING_TITLE: ReadonlySet<OpportunityType> = new Set<OpportunityType>(["food_cost_risk", "profit_risk"])
const QUIET_DAYS = 7

export function answeredBy(
  decisions: ReadonlyArray<{ storeId: string; opportunityType: string; opportunityTitle: string; decidedAt: Date }>,
  now: Date,
): (o: { storeId: string; opportunityType: OpportunityType; title: string }) => boolean {
  const since = now.getTime() - QUIET_DAYS * 86_400_000
  const exact = new Set(decisions.map((d) => `${d.storeId}|${d.opportunityType}|${d.opportunityTitle}`))
  const lately = new Set(decisions.filter((d) => d.decidedAt.getTime() >= since).map((d) => `${d.storeId}|${d.opportunityType}`))
  return (o) =>
    exact.has(`${o.storeId}|${o.opportunityType}|${o.title}`) ||
    (MOVING_TITLE.has(o.opportunityType) && lately.has(`${o.storeId}|${o.opportunityType}`))
}
