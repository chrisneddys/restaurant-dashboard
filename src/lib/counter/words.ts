/**
 * What the dashboard calls each thing, once. A page, an email or Ask that
 * prints one of these reads it from here, so a name is changed in one place
 * and no two screens call the same figure two things (owner, 2026-12-23).
 * The figures themselves keep their own single owners (`pnl.ts`,
 * `prime-cost.ts`, `commission.ts`); this file is only the words. The menu loads
 * it on every screen, so words only some pages need are in `page-words.ts`.
 */

/** After discounts, refunds and cancelled orders, before sales tax. */
export const SALES = "Sales"
/** Sales less every cost on file. Was also "Estimated profit", "Bottom line" and "EBITDA". */
export const KEPT = "Kept"
/** What Uber Eats, DoorDash and Grubhub take. Was also "Marketplace fees", "Commission" and "3P". */
export const APP_FEES = "App fees"
/** What the card processor kept on register and website card sales. */
export const CARD_FEES = "Card fees"
/** What the food in sold dishes cost. Was also "COGS" and "Cost of goods". */
export const FOOD_COST = "Food cost"
/** Prime cost. */
export const FOOD_AND_LABOR = "Food and labor"

/** A store's stage as its own form says it. */
export function stageWord(stage: string | null | undefined): string {
  if (stage === "ready") return "Open"
  return stage === "warming_up" ? "Just opened" : "Not open yet"
}
