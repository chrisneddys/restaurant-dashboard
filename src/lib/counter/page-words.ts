/**
 * The rest of `words.ts`: names and phrases only some pages print, kept out of
 * the code every screen loads first. Same rule: said here once, read everywhere.
 */

/** A store's monthly costs, as its form, the P&L and the gap lists all name them. */
export const STORE_COST = {
  rent: "Rent",
  fixedPay: "Fixed pay",
  cleaning: "Cleaning",
  linen: "Linen",
} as const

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
