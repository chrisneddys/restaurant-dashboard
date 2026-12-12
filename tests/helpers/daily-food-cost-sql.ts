/*
 * A stand-in for Postgres running `loadDailyFoodCost`'s grouped query
 * (src/app/actions/store/pnl-actions.ts), for tests that mock `prisma`.
 *
 * It reads the query's bound values in the order the query binds them —
 * store ids, account id, first day, last day, then the Packaging category when
 * packaging is out of food cost — applies the same filters, and adds each
 * store-day's `lineCost`s the way Postgres does: every float8 cast to numeric
 * at 15 significant digits (`DBL_DIG`, what PG's `float8 -> numeric` keeps),
 * then summed exactly. Exact decimal sums come from BigInt, so the answer does
 * not depend on the order of `rows`, just as the database's does not.
 */

type CostRow = {
  storeId: string
  date: Date
  category: string
  status: string
  lineCost: number
}

type SqlLike = { values: unknown[]; sql?: string; text?: string; strings?: readonly string[] }

/** `v` as Postgres's `v::float8::numeric` would hold it: an exact (mantissa, scale) pair. */
function toNumeric(v: number): { m: bigint; scale: number } {
  const s = v.toPrecision(15)
  const [mant, expPart] = s.split("e")
  const exp = expPart ? Number(expPart) : 0
  const neg = mant.startsWith("-")
  const body = neg ? mant.slice(1) : mant
  const [int, fracRaw = ""] = body.split(".")
  // `%g` drops trailing zeros, so Postgres's numeric carries none.
  const frac = fracRaw.replace(/0+$/, "")
  let digits = int + frac
  let scale = frac.length - exp
  if (scale < 0) {
    digits = digits + "0".repeat(-scale)
    scale = 0
  }
  const m = BigInt(digits) * (neg ? -1n : 1n)
  return { m, scale }
}

/** The exact decimal sum of `vs`, as numeric text. */
export function numericSum(vs: number[]): string {
  const ns = vs.map(toNumeric)
  const scale = ns.reduce((s, n) => Math.max(s, n.scale), 0)
  let total = 0n
  for (const n of ns) total += n.m * 10n ** BigInt(scale - n.scale)
  const neg = total < 0n
  const abs = (neg ? -total : total).toString().padStart(scale + 1, "0")
  const text = scale === 0 ? abs : `${abs.slice(0, abs.length - scale)}.${abs.slice(abs.length - scale)}`
  return (neg ? "-" : "") + text
}

const ymd = (d: Date) => d.toISOString().slice(0, 10)

/**
 * `prisma.$queryRaw` for the food-cost query over `rows`, with `storeAccount`
 * standing in for the join on "Store". Returns `null` for any other query.
 */
export function runDailyFoodCostSql(
  sql: SqlLike,
  rows: CostRow[],
  storeAccount: Map<string, string>,
): Array<{ storeId: string; day: string; cost: string }> | null {
  const text = sql.sql ?? sql.text ?? (sql.strings ?? []).join("?")
  if (!text.includes(`FROM "DailyCogsItem" d`)) return null
  const [storeIds, accountId, first, last, packaging] = sql.values as [
    string[],
    string,
    string,
    string,
    string | undefined,
  ]
  const groups = new Map<string, number[]>()
  for (const r of rows) {
    const day = ymd(r.date)
    if (!storeIds.includes(r.storeId)) continue
    if (storeAccount.get(r.storeId) !== accountId) continue
    if (day < first || day > last) continue
    if (r.status === "UNMAPPED") continue
    if (packaging !== undefined && r.category === packaging) continue
    const key = `${r.storeId}\u0000${day}`
    const list = groups.get(key)
    if (list) list.push(r.lineCost)
    else groups.set(key, [r.lineCost])
  }
  return [...groups.entries()]
    .map(([key, costs]) => {
      const [storeId, day] = key.split("\u0000")
      return { storeId, day, cost: numericSum(costs) }
    })
    .sort((a, b) => (a.storeId === b.storeId ? (a.day < b.day ? -1 : 1) : a.storeId < b.storeId ? -1 : 1))
}
