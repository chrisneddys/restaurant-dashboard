/**
 * Sales that reach no recipe: a menu item or modifier that sells but has no
 * link to a recipe, so its ingredients are never counted as used. The nightly
 * audit (`scripts/audit/unlinked-sales.ts`) lists them so a new menu button
 * can't go uncounted quietly.
 *
 * "Linked" is decided where Bought vs sold decides it (`loadUseInputs` in
 * adapters/bought-vs-sold.ts); the script reads the same links.
 */

/** The owner's skip list: lines that are meant to reach no recipe. */
export const IGNORED_UNLINKED: ReadonlyArray<string | RegExp> = [
  "Cheese On The Side",
  "Light Salt",
  "Grilled Cheese Top Bun",
  /^Open item/i,
]

/** Whether `name` is on the owner's skip list (exact names compare case- and space-insensitively). */
export function isIgnoredUnlinked(name: string): boolean {
  const n = name.trim().toLowerCase()
  return IGNORED_UNLINKED.some((p) => (typeof p === "string" ? p.toLowerCase() === n : p.test(name.trim())))
}

export type UnlinkedSaleRow = {
  kind: "item" | "addOn"
  name: string
  store: string
  qty: number
  linked: boolean
  /** Optional: a row can also be marked ignored by the caller; the skip list is applied here regardless. */
  ignored?: boolean
}

export type UnlinkedSale = { name: string; kind: string; stores: string[]; qty: number }

/** The sold lines with no recipe, one per (kind, name) across stores, biggest quantity first. */
export function unlinkedSales(rows: UnlinkedSaleRow[]): UnlinkedSale[] {
  const by = new Map<string, UnlinkedSale>()
  for (const r of rows) {
    if (r.linked || r.ignored || isIgnoredUnlinked(r.name)) continue
    const key = `${r.kind}|${r.name}`
    const cur = by.get(key) ?? { name: r.name, kind: r.kind, stores: [], qty: 0 }
    cur.qty += r.qty
    if (!cur.stores.includes(r.store)) cur.stores.push(r.store)
    by.set(key, cur)
  }
  return [...by.values()].sort((a, b) => b.qty - a.qty || a.name.localeCompare(b.name))
}
