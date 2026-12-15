/*
 * A stand-in for Postgres running the COGS page's category query
 * (`cogsCategoriesSql` in src/lib/counter/cogs.ts), for tests that mock
 * `prisma`.
 *
 * It reads the bound values in the order the query binds them — store ids,
 * account id, first day, last day, then the Packaging category when packaging
 * is out of food cost — applies the same filters (the join on "Store" is
 * `storeAccount`), sums each category's non-UNMAPPED `lineCost` the way
 * Postgres does (`numericSum`: float8 cast at 15 digits, then exact), counts
 * lines, and returns the categories in the query's order (bytewise text).
 */
import { numericSum } from "./daily-food-cost-sql"

type Row = {
  storeId: string
  date: Date
  category: string
  status: string
  partialCost: boolean
  lineCost: number
}

type SqlLike = { values: unknown[]; sql?: string; text?: string; strings?: readonly string[] }

const ymd = (d: Date) => d.toISOString().slice(0, 10)

export function runCogsCategoriesSql(
  sql: SqlLike,
  rows: Row[],
  storeAccount: Map<string, string>,
): Array<{ category: string; cost: string; lines: number; unmapped: number; partial: number }> | null {
  const text = sql.sql ?? sql.text ?? (sql.strings ?? []).join("?")
  if (!text.includes(`GROUP BY d."category"`) || !text.includes(`FROM "DailyCogsItem" d`)) return null
  const [storeIds, accountId, first, last, packaging] = sql.values as [
    string[],
    string,
    string,
    string,
    string | undefined,
  ]
  const groups = new Map<string, Row[]>()
  for (const r of rows) {
    const day = ymd(r.date)
    if (!storeIds.includes(r.storeId)) continue
    if (storeAccount.get(r.storeId) !== accountId) continue
    if (day < first || day > last) continue
    if (packaging !== undefined && r.category === packaging) continue
    const list = groups.get(r.category)
    if (list) list.push(r)
    else groups.set(r.category, [r])
  }
  return [...groups.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([category, rs]) => {
      const costed = rs.filter((r) => r.status !== "UNMAPPED").map((r) => r.lineCost)
      return {
        category,
        cost: costed.length === 0 ? "0" : numericSum(costed),
        lines: rs.length,
        unmapped: rs.filter((r) => r.status === "UNMAPPED").length,
        partial: rs.filter((r) => r.partialCost).length,
      }
    })
}
