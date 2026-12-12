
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

export function listWords(names: ReadonlyArray<string>): string {
  if (names.length <= 1) return names.join("")
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`
}

/** "boxes" → "box", "cases of 6" → "case of 6": a box name for one of it. */
export function singular(label: string): string {
  const [first, ...rest] = label.split(" ")
  const one = /(?:x|ch|sh)es$/i.test(first) ? first.slice(0, -2) : /s$/i.test(first) ? first.slice(0, -1) : first
  return [one, ...rest].join(" ")
}
