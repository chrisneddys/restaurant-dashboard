/*
 * A stand-in for Postgres running the grouped `DailyCogsItem` sums that sum
 * float8 columns as exact `numeric` and send them back as text:
 *
 *   - `getItemEconomics` (src/lib/counter/item-economics.ts)
 *   - the dish query in `loadMenuItems` (src/lib/counter/adapters/menu-items.ts)
 *   - Inventory's "used" (src/lib/counter/adapters/inventory.ts)
 *   - Product usage's units per recipe and cost per day
 *     (src/lib/counter/adapters/product-usage.ts)
 *   - the Packaging page's total and per-name sums (src/lib/packaging-costs.ts)
 *
 * Each query is recognised by its text, its bound values are read in the order
 * the query binds them, the same filters are applied (the join on "Store" is
 * `storeAccount`), and each sum is `numericSum` from `daily-food-cost-sql.ts`:
 * every float8 cast to numeric at 15 significant digits, then added exactly.
 * So the answer does not depend on the order of `rows`, as the database's does
 * not, and groups come back in the order each query states (text by code unit,
 * nulls last, false before true).
 */
import { numericSum } from "./daily-food-cost-sql"

export interface NumericCogsRow {
  storeId: string
  date: Date
  itemName: string
  category: string
  recipeId: string | null
  status: string
  qtySold: number
  salesRevenue: number
  lineCost: number
  partialCost: boolean
  costSource: string | null
}

export interface CogsSqlOptions {
  /** store id -> account id; a store missing from the map is in every account. */
  storeAccount?: Map<string, string>
  /**
   * Skip the date bounds, as the `groupBy` stand-in these replace
   * (`cogsGroupBy`) always did. The fixtures in many older tests sit on a
   * fixed day whatever range the test asks for.
   */
  ignoreDates?: boolean
}

type Call = { text: string; values: unknown[] }

/** `$queryRaw`'s arguments — a `Prisma.sql` object or a tagged template — as text and values. */
export function sqlCall(args: unknown[]): Call {
  const first = args[0] as
    | { sql?: string; text?: string; strings?: readonly string[]; values?: unknown[] }
    | readonly string[]
  if (Array.isArray(first)) {
    return { text: (first as readonly string[]).join("?"), values: args.slice(1) }
  }
  const o = first as { sql?: string; text?: string; strings?: readonly string[]; values?: unknown[] }
  return { text: o.sql ?? o.text ?? (o.strings ?? []).join("?"), values: o.values ?? [] }
}

const ymd = (v: unknown): string =>
  v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10)

const cmpText = (a: string | null, b: string | null): number => {
  if (a === b) return 0
  if (a === null) return 1
  if (b === null) return -1
  return a < b ? -1 : 1
}

function inScope(
  r: NumericCogsRow,
  storeIds: string[],
  accountId: string,
  first: unknown,
  last: unknown,
  opts: CogsSqlOptions,
): boolean {
  if (!storeIds.includes(r.storeId)) return false
  const owner = opts.storeAccount?.get(r.storeId)
  if (owner !== undefined && owner !== accountId) return false
  if (!opts.ignoreDates) {
    const day = ymd(r.date)
    if (first !== undefined && day < ymd(first)) return false
    if (last !== undefined && day > ymd(last)) return false
  }
  return true
}

function groupRows<K extends Record<string, unknown>>(
  rows: NumericCogsRow[],
  key: (r: NumericCogsRow) => K,
): Array<{ key: K; rows: NumericCogsRow[] }> {
  const groups = new Map<string, { key: K; rows: NumericCogsRow[] }>()
  for (const r of rows) {
    const k = key(r)
    const id = JSON.stringify(k)
    const g = groups.get(id)
    if (g) g.rows.push(r)
    else groups.set(id, { key: k, rows: [r] })
  }
  return [...groups.values()]
}

const sums = (rs: NumericCogsRow[]) => ({
  qtySold: numericSum(rs.map((r) => r.qtySold)),
  salesRevenue: numericSum(rs.map((r) => r.salesRevenue)),
  lineCost: numericSum(rs.map((r) => r.lineCost)),
  rows: rs.length,
})

/**
 * The answer to one of the queries above over `rows`, or `null` when `args`
 * is some other query (so a test can fall through to its own handler).
 */
export function answerCogsNumericSql(
  args: unknown[],
  rows: NumericCogsRow[],
  opts: CogsSqlOptions = {},
): unknown[] | null {
  const { text, values } = sqlCall(args)
  if (!text.includes('"DailyCogsItem"') || !text.includes("::numeric")) return null

  // getItemEconomics: storeIds, accountId, first, last[, itemName]
  if (text.includes('d."storeId" AS "storeId"') && text.includes('AS "rows"')) {
    const [storeIds, accountId, first, last, itemName] = values as [string[], string, string, string, string?]
    const hit = rows.filter(
      (r) =>
        inScope(r, storeIds, accountId, first, last, opts) &&
        (itemName === undefined || r.itemName === itemName),
    )
    return groupRows(hit, (r) => ({
      storeId: r.storeId,
      itemName: r.itemName,
      category: r.category,
      recipeId: r.recipeId,
      status: r.status,
      partialCost: r.partialCost,
      costSource: r.costSource,
    }))
      .sort(
        (a, b) =>
          cmpText(a.key.storeId, b.key.storeId) ||
          cmpText(a.key.itemName, b.key.itemName) ||
          cmpText(a.key.category, b.key.category) ||
          cmpText(a.key.recipeId, b.key.recipeId) ||
          cmpText(a.key.status, b.key.status) ||
          Number(a.key.partialCost) - Number(b.key.partialCost) ||
          cmpText(a.key.costSource, b.key.costSource),
      )
      .map((g) => ({ ...g.key, ...sums(g.rows) }))
  }

  // loadMenuItems' dishes: storeIds, accountId, first, last, packaging category
  if (text.includes('d."recipeId" AS "recipeId"') && text.includes('AS "rows"')) {
    const [storeIds, accountId, first, last, packaging] = values as [string[], string, string, string, string]
    const hit = rows.filter(
      (r) => inScope(r, storeIds, accountId, first, last, opts) && r.category !== packaging,
    )
    return groupRows(hit, (r) => ({
      recipeId: r.recipeId,
      itemName: r.itemName,
      category: r.category,
      status: r.status,
      partialCost: r.partialCost,
      costSource: r.costSource,
    }))
      .sort(
        (a, b) =>
          cmpText(a.key.recipeId, b.key.recipeId) ||
          cmpText(a.key.itemName, b.key.itemName) ||
          cmpText(a.key.category, b.key.category) ||
          cmpText(a.key.status, b.key.status) ||
          Number(a.key.partialCost) - Number(b.key.partialCost) ||
          cmpText(a.key.costSource, b.key.costSource),
      )
      .map((g) => ({ ...g.key, ...sums(g.rows) }))
  }

  // Inventory "used": storeId, accountId[, first day]
  if (text.includes('AS "used"')) {
    const [storeId, accountId, first] = values as [string, string, string?]
    const hit = rows.filter((r) => inScope(r, [storeId], accountId, first, undefined, opts))
    return [{ used: hit.length ? numericSum(hit.map((r) => r.lineCost)) : null }]
  }

  // Product usage, units per recipe: storeIds, accountId, start, end
  if (text.includes("AS rid")) {
    const [storeIds, accountId, first, last] = values as [string[], string, Date, Date]
    const hit = rows.filter((r) => r.recipeId !== null && inScope(r, storeIds, accountId, first, last, opts))
    return groupRows(hit, (r) => ({ rid: r.recipeId as string }))
      .sort((a, b) => cmpText(a.key.rid, b.key.rid))
      .map((g) => ({ rid: g.key.rid, units: numericSum(g.rows.map((r) => r.qtySold)) }))
  }

  // Product usage, cost per day: storeIds, accountId, start, end
  if (text.includes("AS v")) {
    const [storeIds, accountId, first, last] = values as [string[], string, Date, Date]
    const hit = rows.filter((r) => inScope(r, storeIds, accountId, first, last, opts))
    return groupRows(hit, (r) => ({ d: ymd(r.date) }))
      .sort((a, b) => cmpText(a.key.d, b.key.d))
      .map((g) => ({ d: new Date(`${g.key.d}T00:00:00.000Z`), v: numericSum(g.rows.map((r) => r.lineCost)) }))
  }

  // Packaging page, per POS name: storeIds, accountId, first, last
  if (text.includes("BOOL_OR")) {
    const [storeIds, accountId, first, last] = values as [string[], string, string, string]
    const hit = rows.filter((r) => inScope(r, storeIds, accountId, first, last, opts) && r.category === "Packaging")
    return groupRows(hit, (r) => ({ itemName: r.itemName }))
      .sort((a, b) => cmpText(a.key.itemName, b.key.itemName))
      .map((g) => ({
        itemName: g.key.itemName,
        qtySold: numericSum(g.rows.map((r) => r.qtySold)),
        lineCost: numericSum(g.rows.map((r) => r.lineCost)),
        partialCost: g.rows.some((r) => r.partialCost),
      }))
  }

  // Packaging page, total COGS: storeIds, accountId, first, last
  if (text.includes('AS "lineCost"')) {
    const [storeIds, accountId, first, last] = values as [string[], string, string, string]
    const hit = rows.filter((r) => inScope(r, storeIds, accountId, first, last, opts))
    return [{ lineCost: hit.length ? numericSum(hit.map((r) => r.lineCost)) : null }]
  }

  return null
}

/**
 * A `$queryRaw` implementation: these queries answered over `rows`, anything
 * else handed to `inner` (default: no rows).
 */
export function cogsNumericRaw(
  rows: NumericCogsRow[],
  inner: (...args: unknown[]) => unknown = async () => [],
  opts: CogsSqlOptions = { ignoreDates: true },
) {
  return (...args: unknown[]) => {
    const hit = answerCogsNumericSql(args, rows, opts)
    return hit !== null ? Promise.resolve(hit) : inner(...args)
  }
}
