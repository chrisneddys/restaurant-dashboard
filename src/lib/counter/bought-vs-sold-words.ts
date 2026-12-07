import type { BvsScope } from "@/lib/counter/bought-vs-sold"

/**
 * The words of bought versus sold. Apart from the arithmetic
 * (`bought-vs-sold.ts`) so the page's client can read them: that file reaches
 * the pack rule, which is built on the database client and must stay on the
 * server. Types only are imported from it here.
 */

/** The company's scope id; every other scope id is a store's. */
export const ALL_STORES_SCOPE = "all"

/** The week key for the four finished weeks together. */
export const LAST_4_WEEKS = "4w"

/** One sentence, shown wherever a gap is: what the gap still holds. */
export const UNTRACKED_NOTE =
  "Staff meals, free food and remakes are not recorded yet, so they are inside the gap."

export function listWords(names: ReadonlyArray<string>): string {
  if (names.length <= 1) return names.join("")
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`
}

const usd = (n: number) => `$${Math.round(Math.abs(n)).toLocaleString("en-US")}`

/**
 * The sentence the Summary opens with. `when` is how the span is said at the
 * start of a sentence ("In the week of 23–29 Nov"); `stores` is how many the
 * company holds.
 */
export function summarySentence(scope: BvsScope, when: string, stores: number): string {
  const who = scope.id !== ALL_STORES_SCOPE ? scope.name : stores > 1 ? `the ${stores} stores together` : "the store"
  const t = scope.totals
  if (t.basisDollars === null) {
    const none = t.noBills > 0 ? " There are no bills on file to set against what sold." : ""
    return `${when}, nothing can be compared for ${who} yet.${none}`
  }
  const more = t.basisDollars >= 0
  const amount = `${usd(t.basisDollars)} ${more ? "more" : "less"}`
  const over = `${t.checked} ${t.checked === 1 ? "item" : "items"}`
  if (t.compared === t.checked) {
    return `${when}, ${who} used ${amount} than the orders needed, over the ${over} counted at both ends.`
  }
  const shelf = more ? "some of that may still be on the shelf" : "some of what sold came off the shelf"
  if (t.compared > 0) {
    return `${when}, ${who} went through ${amount} than the orders needed, over ${over}. Only ${t.compared} ${t.compared === 1 ? "was" : "were"} counted at both ends, so for the rest ${shelf}.`
  }
  return `${when}, ${who} bought ${amount} than the orders needed, over the ${over} that can be checked. The shelves were not counted at both ends, so ${shelf}.`
}
