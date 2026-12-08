import type { BvsRow, BvsScope } from "@/lib/counter/bought-vs-sold"

/**
 * The words of bought versus sold. Apart from the arithmetic
 * (`bought-vs-sold.ts`) so the page's client can read them: that file reaches
 * the pack rule, which is built on the database client and must stay on the
 * server. Types only are imported from it here.
 *
 * The owner's word is "inventory": nothing here says "count".
 */

/** The company's scope id; every other scope id is a store's. */
export const ALL_STORES_SCOPE = "all"

/** The week key for the four finished weeks together. */
export const LAST_4_WEEKS = "4w"

/** One sentence, shown wherever a difference is: what it still holds. */
export const UNTRACKED_NOTE = "Staff meals, comps and remakes aren't recorded, so they are part of any gap."

/** Shown wherever bought is set against sold with no inventories at both ends. */
export const TIMING_NOTE = "Bought is by the invoice date, so one late delivery can swing a week by hundreds of dollars."

/** Shown with a four-week difference that has no inventories behind it. */
export const FOUR_WEEK_NOTE = "This is bought against sold over four weeks, not what is missing."

export function listWords(names: ReadonlyArray<string>): string {
  if (names.length <= 1) return names.join("")
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`
}

const usd = (n: number) => `$${Math.round(Math.abs(n)).toLocaleString("en-US")}`
const SMALL = ["no", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"]
const numberWord = (n: number) => SMALL[n] ?? String(n)

/**
 * The biggest item pulling the same way as the net, with its own figure and
 * the store it sits in when one store carries it; then the biggest pulling
 * the other way, by name. The net hides both, so each is said on its own: an
 * item's figure can be larger than the net, and is never called "part of" it.
 */
function biggestSay(rows: ReadonlyArray<BvsRow>, total: number, verb: "bought" | "used"): string {
  const sized = rows
    .filter((r) => r.basis?.dollars != null && Math.round(r.basis.dollars) !== 0)
    .sort((a, b) => Math.abs(b.basis!.dollars!) - Math.abs(a.basis!.dollars!))
  const up = total >= 0
  const top = sized.find((r) => r.basis!.dollars! > 0 === up)
  if (!top) return ""
  const other = sized.filter((r) => r.basis!.dollars! > 0 !== up).slice(0, 3)
  const where = top.mostly ? `, almost all at ${top.mostly}` : ""
  const first = ` The biggest is ${top.name}, ${usd(top.basis!.dollars!)} ${up ? "more" : "less"} ${verb} than sold${where}.`
  return other.length > 0 ? `${first} ${listWords(other.map((r) => r.name))} went the other way.` : first
}

/**
 * The sentence the Summary opens with. `when` is how the span is said at the
 * start of a sentence ("Over the last four weeks"); `stores` is how many the
 * company holds. It says the net, the biggest item each way, and that nothing
 * is known to be missing without two inventories. It never guesses where a
 * difference went.
 */
export function summarySentence(scope: BvsScope, when: string, stores: number): string {
  const all = scope.id === ALL_STORES_SCOPE
  const many = all && stores > 1
  const who = !all ? scope.name : many ? `the ${numberWord(stores)} stores` : "the store"
  const they = many ? "they" : "it"
  const t = scope.totals
  if (t.basisDollars === null) {
    if (t.weekOnly > 0) {
      return `${when} there is no difference to show for ${who}: one week of invoices against one week of sales is mostly delivery dates. Bought and sold are listed below; the last four weeks together say more.`
    }
    const none = t.noBills > 0 ? " There are no invoices on file to set against what sold." : ""
    return `${when} nothing can be compared for ${who} yet.${none}`
  }
  const more = t.basisDollars >= 0
  const amount = `${usd(t.basisDollars)} ${more ? "more" : "less"} food than ${they} sold`
  if (t.compared === t.checked) {
    return `${when} ${who} used ${amount}, over the ${t.checked} ${t.checked === 1 ? "item" : "items"} with an inventory at the start and end.${biggestSay(scope.rows, t.basisDollars, "used")}`
  }
  const biggest = biggestSay(scope.rows, t.basisDollars, "bought")
  if (t.compared > 0) {
    return `${when} ${who} went through ${amount}, over ${t.checked} items.${biggest} Only ${t.compared} had an inventory at the start and end; for the rest it is bought against sold, not what is missing.`
  }
  const until = many ? "each store has" : `${all ? "the store" : scope.name} has`
  return `${when} ${who} bought ${amount}.${biggest} We can't say what went missing until ${until} an inventory at the start and end of a week.`
}

/**
 * The two caveats, for the first screen: which stores are missing invoices
 * for how many items, and what is not recorded at all. `stores` are the store
 * scopes in view (all of them for the company, one for a store).
 */
export function caveatLine(stores: ReadonlyArray<BvsScope>): string {
  const missing = stores.filter((s) => s.totals.noBills > 0)
  if (missing.length === 0) return UNTRACKED_NOTE
  const items = (n: number) => `${n} ${n === 1 ? "item" : "items"}`
  const said =
    missing.length === 1
      ? `${missing[0].name} is missing invoices for ${items(missing[0].totals.noBills)}`
      : `${listWords(missing.map((s) => `${s.name} (${items(s.totals.noBills)})`))} are missing invoices`
  return `${said}, so those aren't included. ${UNTRACKED_NOTE}`
}

/** "boxes" → "box", "cases of 6" → "case of 6": a box name for one of it. */
export function singular(label: string): string {
  const [first, ...rest] = label.split(" ")
  const one = /(?:x|ch|sh)es$/i.test(first) ? first.slice(0, -2) : /s$/i.test(first) ? first.slice(0, -1) : first
  return [one, ...rest].join(" ")
}
