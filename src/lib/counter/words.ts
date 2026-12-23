/**
 * What the dashboard calls each thing, once. A page, an email or Ask that
 * prints one of these reads it from here, so a name is changed in one place
 * and no two screens call the same figure two things (owner, 2026-12-23).
 * The figures themselves keep their own single owners (`pnl.ts`,
 * `prime-cost.ts`, `commission.ts`); this file is only the words.
 */

/** After discounts and refunds, before sales tax. */
export const SALES = "Sales"
/** Sales less every cost on file. Was also "Estimated profit", "Bottom line" and "EBITDA". */
export const KEPT = "Kept"
/** What Uber Eats, DoorDash and Grubhub take. Was also "Marketplace fees", "Commission" and "3P". */
export const APP_FEES = "App fees"
/** What the food in sold dishes cost. Was also "COGS" and "Cost of goods". */
export const FOOD_COST = "Food cost"
/** Prime cost. */
export const FOOD_AND_LABOR = "Food and labor"

/** A store's monthly costs, as its form, the P&L and the gap lists all name them. */
export const STORE_COST = {
  rent: "Rent",
  fixedPay: "Fixed pay",
  cleaning: "Cleaning",
  linen: "Linen",
} as const

/** "$2,300, 24.1% of app sales (part estimated)". One base for the percent: app sales after discounts. */
export function appFeeWords(f: { fees: string; share: string | null; estimated: boolean }): string {
  return `${f.fees}${f.share ? `, ${f.share} of app sales` : ""}${f.estimated ? " (part estimated)" : ""}`
}

export type InvoiceStanding = { tone: "good" | "warn" | "bad" | "off"; word: string }

/**
 * Where one bill stands, in one word set: Checked, Needs a look, Doesn't add
 * up, Credit, Set aside, Being read. `gap` is a total that does not match its
 * lines and has not been accepted.
 */
export function invoiceStanding(i: { status: string; gap?: boolean; isReturn?: boolean }): InvoiceStanding {
  if (i.status === "REJECTED") return { tone: "off", word: "Set aside" }
  if (i.gap) return { tone: "bad", word: "Doesn't add up" }
  if (i.status === "REVIEW") return { tone: "warn", word: "Needs a look" }
  if (i.status !== "APPROVED" && i.status !== "MATCHED") return { tone: "off", word: "Being read" }
  return { tone: "good", word: i.isReturn ? "Credit" : "Checked" }
}

/** A store's stage as its own form says it. */
export function stageWord(stage: string | null | undefined): string {
  if (stage === "ready") return "Open"
  return stage === "warming_up" ? "Just opened" : "Not open yet"
}

/** A dish or an add-on nothing is known about: "7 add-ons have no recipe". */
export function noRecipeWords(n: number, one: "dish" | "add-on"): string {
  const many = one === "dish" ? "dishes" : "add-ons"
  return `${n.toLocaleString("en-US")} ${n === 1 ? one : many} ${n === 1 ? "has" : "have"} no recipe`
}

/** Menu profit's four groups. */
export const MENU_GROUP: Record<"STAR" | "PLOWHORSE" | "PUZZLE" | "DOG", string> = {
  STAR: "Keep selling",
  PLOWHORSE: "Look at price",
  PUZZLE: "Push more",
  DOG: "Think about",
}
