/*
 * A stand-in for Postgres running the invoice-side sums that add
 * `InvoiceLineItem.extendedPrice` (float8) as exact `numeric` and send the
 * sums back as text:
 *
 *   - Product usage's purchased per ingredient and per day
 *     (adapters/product-usage.ts)
 *
 * Each query is recognised by its text. The purchase rule
 * (`purchaseLineFilterSql`) is applied from its bound values — account, the
 * stores (and the unassigned half when the query says `IS NULL)`), the
 * optional `from`/`to` — plus a matched ingredient and a status other than
 * REJECTED. Each sum is `numericSum`: every float8 cast to numeric at 15
 * significant digits, then added exactly, so the answer does not depend on the
 * order of `lines`. Groups come back in the order each query states.
 */
import { Prisma } from "@/generated/prisma/client"
import { numericSum } from "./daily-food-cost-sql"

export interface PurchaseLine {
  accountId: string
  storeId: string | null
  invoiceDate: Date | null
  status: string
  canonicalIngredientId: string | null
  extendedPrice: number
}

const ymd = (d: Date) => d.toISOString().slice(0, 10)

/** `$queryRaw`'s arguments, flattened as Prisma flattens them (nested `Prisma.sql` inlined). */
function flatten(args: unknown[]): { text: string; values: unknown[] } {
  const first = args[0]
  const q = Array.isArray(first)
    ? Prisma.sql(first as unknown as TemplateStringsArray, ...(args.slice(1) as Prisma.Sql[]))
    : (first as Prisma.Sql)
  return { text: q.sql, values: q.values }
}


/** The answer to one of the queries above over `lines`, or `null` for any other query. */
export function answerPurchaseNumericSql(args: unknown[], lines: PurchaseLine[]): unknown[] | null {
  const { text, values } = flatten(args)
  if (!text.includes('"InvoiceLineItem"') || !text.includes("::numeric")) return null

  // purchaseLineFilterSql's values: accountId, the store ids, then from/to when bound.
  const accountId = values[0] as string
  let k = 1
  const storeIds: string[] = []
  while (typeof values[k] === "string") storeIds.push(values[k++] as string)
  const from = text.includes('"invoiceDate" >= ?') ? (values[k++] as Date) : null
  const to = text.includes('"invoiceDate" <= ?') ? (values[k++] as Date) : null
  const withUnassigned = text.includes('"storeId" IS NULL)')

  let hit = lines.filter(
    (l) =>
      l.accountId === accountId &&
      (l.storeId === null ? withUnassigned : storeIds.includes(l.storeId)) &&
      l.canonicalIngredientId !== null &&
      l.status !== "REJECTED" &&
      (from === null || (l.invoiceDate !== null && ymd(l.invoiceDate) >= ymd(from))) &&
      (to === null || (l.invoiceDate !== null && ymd(l.invoiceDate) <= ymd(to))),
  )
  const sum = (ls: PurchaseLine[]) => numericSum(ls.map((l) => l.extendedPrice))
  const groups = (key: (l: PurchaseLine) => string) => {
    const m = new Map<string, PurchaseLine[]>()
    for (const l of hit) m.set(key(l), [...(m.get(key(l)) ?? []), l])
    return [...m.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
  }

  // Product usage, purchased per ingredient
  if (text.includes("AS cid")) return groups((l) => l.canonicalIngredientId!).map(([cid, ls]) => ({ cid, spend: sum(ls) }))

  // Product usage, purchased per invoice day
  if (text.includes('"invoiceDate" AS d')) {
    hit = hit.filter((l) => l.invoiceDate !== null)
    return groups((l) => ymd(l.invoiceDate!)).map(([d, ls]) => ({ d: new Date(`${d}T00:00:00.000Z`), v: sum(ls) }))
  }

  return null
}
