/**
 * An in-memory database for `batchCanonicalCosts`, and a fixture that walks
 * every provenance path it has.
 *
 * The fake answers the queries the way Postgres would for the WHERE shapes the
 * function has used: the old chain's id lists (`canonicalIngredientId = ANY(ids)`,
 * `{ in: ids }`) and the flattened reads' account filters (the
 * `ANY(ARRAY(SELECT ...))` subquery, `{ canonicalIngredient: { accountId } }`).
 * Both shapes run against the same rows, so a test can hold the old output and
 * the new side by side. A where key it does not understand throws, so a filter
 * cannot be dropped silently.
 *
 * Rows come back in fixture order (heap order) unless the query orders them,
 * and rows a query's order leaves tied keep heap order too. That is how a test
 * shows a choice does not depend on row order: shuffle the fixture's arrays
 * and the answer must not move.
 * It also answers the one-ingredient reads of `getCanonicalIngredientCost` and
 * the read-once `loadCostReads`, so those two can be held side by side.
 *
 * A query is held until `pump` releases its round, which is how a test counts
 * the chain's depth: one round per sequential step.
 */
import { vi } from "vitest"

type Invoice = {
  id: string
  accountId: string
  storeId: string | null
  status: string
  invoiceDate: Date | null
  vendorName: string
  reviewReasons: unknown
  createdAt: Date
}

type Line = {
  id: string
  invoiceId: string
  canonicalIngredientId: string | null
  sku: string | null
  productName: string
  quantity: number
  unit: string | null
  packSize: number | null
  unitSize: number | null
  unitSizeUom: string | null
  unitPrice: number
  extendedPrice: number
  lineNumber: number
}

type Canonical = {
  id: string
  accountId: string
  recipeUnit: string | null
  costPerRecipeUnit: number | null
  costSource: string | null
  costUpdatedAt: Date | null
  yieldFactor: number
}

type SkuMatch = {
  id: string
  accountId: string
  canonicalIngredientId: string
  vendorKey: string
  sku: string
  conversionFactor: number
  fromUnit: string
  toUnit: string
  confirmedAt: Date
}

type Alias = {
  id: string
  storeId: string
  canonicalIngredientId: string | null
  rawName: string
  conversionFactor: number
  toUnit: string
  createdAt: Date
}

export type FakeDb = {
  canonicals: Canonical[]
  invoices: Invoice[]
  lines: Line[]
  skuMatches: SkuMatch[]
  aliases: Alias[]
}

const d = (s: string) => new Date(`${s}T00:00:00.000Z`)

function inv(id: string, accountId: string, storeId: string | null, date: string | null, extra: Partial<Invoice> = {}): Invoice {
  return {
    id,
    accountId,
    storeId,
    status: "MATCHED",
    invoiceDate: date ? d(date) : null,
    vendorName: "Sysco",
    reviewReasons: null,
    // Received the evening of its date unless a test says otherwise.
    createdAt: new Date(`${date ?? "2026-01-01"}T20:00:00.000Z`),
    ...extra,
  }
}

function ln(id: string, invoiceId: string, canonicalIngredientId: string | null, extra: Partial<Line> = {}): Line {
  const quantity = extra.quantity ?? 10
  const extendedPrice = extra.extendedPrice ?? 40
  return {
    id,
    invoiceId,
    canonicalIngredientId,
    sku: `sku_${id}`,
    productName: `PRODUCT ${id}`,
    unit: "LB",
    packSize: null,
    unitSize: null,
    unitSizeUom: "LB",
    lineNumber: 1,
    ...extra,
    quantity,
    extendedPrice,
    unitPrice: extendedPrice / quantity,
  }
}

function ci(id: string, accountId: string, extra: Partial<Canonical> = {}): Canonical {
  return {
    id,
    accountId,
    recipeUnit: "lb",
    costPerRecipeUnit: null,
    costSource: null,
    costUpdatedAt: null,
    yieldFactor: 1,
    ...extra,
  }
}

/**
 * Two accounts. Account A's canonicals, in order, and the path each takes:
 *
 *  ci_manual_prov      manual cost, provenance from its newest priced line
 *  ci_manual_now       manual cost, no line, no costUpdatedAt -> asOfDate = now
 *  ci_manual_updated   manual cost, no line, asOfDate = costUpdatedAt
 *  ci_beef             invoice lines, spike guard rejects the newest
 *  ci_steady           invoice lines, no spike, newest wins; its newest date
 *                      has two lines on two invoices (the one received last wins)
 *  ci_sauce            lb lines, each recipe unit: only the sku match converts,
 *                      and it has TWO (the most recently confirmed wins)
 *  ci_raw              no recipe unit: raw extendedPrice / quantity
 *  ci_unpriced_alias   every FK line flagged unpriceable -> alias fallback,
 *                      past a null-dated candidate and a flagged one
 *  ci_alias_only       no FK lines, alias fallback with a conversion factor;
 *                      an older alias differing only in case collides with it
 *                      (the newest alias wins)
 *  ci_alias_zero       alias with factor 0 -> skipped; nothing else -> missing
 *  ci_alias_nocand     alias, no candidate line -> missing
 *  ci_missing          nothing at all -> missing
 *  ci_approved         APPROVED invoice whose flagged line still prices
 *  ci_yield            invoice cost with a yield factor carried through; its
 *                      date ties with a line on an invoice received earlier and
 *                      with a later line on its own invoice (line order wins)
 *
 * Every row added for a tie sits AFTER the row the order picks, so the old
 * chain (which took heap order) and the stated order agree on this fixture,
 * and the snapshot of the old chain still holds. Reverse the arrays and only
 * the stated order still gives that answer.
 *
 * Account B has its own canonical, lines, sku match and alias, plus rows that
 * cross the boundary (a B invoice line pointing at A's ci_beef, an A invoice
 * line pointing at B's canonical) which neither account may read.
 */
export function buildFixture(): FakeDb {
  const A = "acct_a"
  const B = "acct_b"
  const flagLine1 = [{ kind: "line_math", lineNumbers: [1] }]

  const canonicals: Canonical[] = [
    ci("ci_manual_prov", A, { costPerRecipeUnit: 3.25, costSource: "manual", costUpdatedAt: d("2026-08-01") }),
    ci("ci_manual_now", A, { recipeUnit: "oz", costPerRecipeUnit: 2.1, costSource: "invoice" }),
    ci("ci_manual_updated", A, { recipeUnit: "each", costPerRecipeUnit: 5, costUpdatedAt: d("2026-07-15") }),
    ci("ci_beef", A),
    ci("ci_steady", A),
    ci("ci_sauce", A, { recipeUnit: "each" }),
    ci("ci_raw", A, { recipeUnit: null }),
    ci("ci_unpriced_alias", A, { recipeUnit: "each" }),
    ci("ci_alias_only", A, { recipeUnit: "each" }),
    ci("ci_alias_zero", A),
    ci("ci_alias_nocand", A),
    ci("ci_missing", A),
    ci("ci_approved", A),
    ci("ci_yield", A, { yieldFactor: 0.8 }),
    ci("ci_b_onion", B),
  ]

  const invoices: Invoice[] = [
    inv("inv_a1", A, "st_a1", "2026-09-01"),
    inv("inv_a2", A, "st_a1", "2026-09-08"),
    // Same date and store as inv_a2, received that morning (before inv_a2).
    inv("inv_a2_early", A, "st_a1", "2026-09-08", { createdAt: new Date("2026-09-08T08:00:00.000Z") }),
    inv("inv_a3", A, "st_a1", "2026-09-15", { vendorName: "Premier Meats" }),
    // Same date as inv_a3, received a day earlier (a resend, say).
    inv("inv_a3_early", A, "st_a1", "2026-09-15", { createdAt: new Date("2026-09-14T20:00:00.000Z") }),
    inv("inv_a4", A, "st_a2", "2026-09-10", { vendorName: "Restaurant Depot" }),
    inv("inv_a_flag", A, "st_a1", "2026-09-20", { reviewReasons: flagLine1 }),
    inv("inv_a_pending", A, "st_a1", "2026-09-25", { status: "PENDING" }),
    inv("inv_a_nodate", A, "st_a1", null),
    inv("inv_a_approved", A, "st_a2", "2026-09-12", { status: "APPROVED", reviewReasons: flagLine1 }),
    inv("inv_b1", B, "st_b1", "2026-09-30", { vendorName: "Other Co" }),
  ]

  const lines: Line[] = [
    // ci_manual_prov: an older line and a newer one; a pending invoice's newer line never counts.
    ln("l_mp_old", "inv_a1", "ci_manual_prov", { quantity: 10, extendedPrice: 30 }),
    ln("l_mp_new", "inv_a2", "ci_manual_prov", { quantity: 10, extendedPrice: 32 }),
    ln("l_mp_pending", "inv_a_pending", "ci_manual_prov", { quantity: 10, extendedPrice: 99 }),
    // ci_beef: $4, $4, then a mis-parse at $400/lb.
    ln("l_beef_1", "inv_a1", "ci_beef", { quantity: 100, extendedPrice: 400, sku: "12345", productName: "GROUND BEEF 80/20" }),
    ln("l_beef_2", "inv_a2", "ci_beef", { quantity: 100, extendedPrice: 400, sku: "12345", productName: "GROUND BEEF 80/20" }),
    ln("l_beef_3", "inv_a3", "ci_beef", { quantity: 1, extendedPrice: 400, sku: "12345", productName: "GROUND BEEF 80/20", lineNumber: 2 }),
    // ci_steady: in band, newest wins.
    ln("l_steady_1", "inv_a1", "ci_steady", { quantity: 10, extendedPrice: 40, lineNumber: 3 }),
    ln("l_steady_2", "inv_a3", "ci_steady", { quantity: 10, extendedPrice: 45, lineNumber: 3 }),
    // Tied on date with l_steady_2, on the invoice received earlier: loses.
    ln("l_steady_2_early", "inv_a3_early", "ci_steady", { quantity: 10, extendedPrice: 46, lineNumber: 3 }),
    // ci_sauce: bought by the pound, used by the each: only a vendor match converts.
    ln("l_sauce_1", "inv_a2", "ci_sauce", { quantity: 20, extendedPrice: 120, lineNumber: 4 }),
    ln("l_sauce_2", "inv_a4", "ci_sauce", { quantity: 10, extendedPrice: 64, lineNumber: 4 }),
    // ci_raw: no recipe unit, so the raw per-CS figure.
    ln("l_raw_1", "inv_a4", "ci_raw", { unit: "CS", unitSizeUom: null, quantity: 2, extendedPrice: 50, lineNumber: 5 }),
    // ci_unpriced_alias: its only FK line sits on a flagged line number.
    ln("l_ua_fk", "inv_a_flag", "ci_unpriced_alias", { quantity: 5, extendedPrice: 50, lineNumber: 1 }),
    // ci_approved: flagged, but the invoice is APPROVED, so it prices.
    ln("l_appr", "inv_a_approved", "ci_approved", { quantity: 10, extendedPrice: 70, lineNumber: 1 }),
    // ci_yield
    ln("l_yield", "inv_a2", "ci_yield", { quantity: 10, extendedPrice: 25, lineNumber: 6 }),
    // Same invoice, later line: loses to line 6.
    ln("l_yield_ln9", "inv_a2", "ci_yield", { quantity: 10, extendedPrice: 27, lineNumber: 9 }),
    // Same date, invoice received earlier: loses.
    ln("l_yield_early", "inv_a2_early", "ci_yield", { quantity: 10, extendedPrice: 26, lineNumber: 1 }),

    // Alias candidates (no canonical FK).
    // Romaine at st_a1: the null-dated invoice sorts first (DESC NULLS FIRST) and is
    // skipped; the flagged one is next and skipped; the 09-08 one prices.
    ln("c_rom_nodate", "inv_a_nodate", null, { productName: "Romaine Hearts", quantity: 1, extendedPrice: 999, lineNumber: 1 }),
    ln("c_rom_flag", "inv_a_flag", null, { productName: "Romaine Hearts", quantity: 1, extendedPrice: 888, lineNumber: 1 }),
    ln("c_rom_ok", "inv_a2", null, { productName: "Romaine Hearts", quantity: 2, extendedPrice: 36, lineNumber: 7 }),
    // Same date and store, invoice received earlier: loses to c_rom_ok.
    ln("c_rom_early", "inv_a2_early", null, { productName: "Romaine Hearts", quantity: 2, extendedPrice: 30, lineNumber: 2 }),
    ln("c_rom_old", "inv_a1", null, { productName: "Romaine Hearts", quantity: 2, extendedPrice: 20, lineNumber: 7 }),
    // Romaine on a pending invoice: excluded by status.
    ln("c_rom_pending", "inv_a_pending", null, { productName: "Romaine Hearts", quantity: 1, extendedPrice: 1, lineNumber: 2 }),
    // Cilantro at st_a2.
    ln("c_cil", "inv_a4", null, { productName: "Cilantro Bunch", quantity: 2, extendedPrice: 24, lineNumber: 8 }),
    // Parsley for the zero-factor alias.
    ln("c_parsley", "inv_a4", null, { productName: "Parsley", quantity: 3, extendedPrice: 9, lineNumber: 9 }),
    // A newer Cilantro line in account B's store: not one of the alias's stores.
    ln("c_cil_b", "inv_b1", null, { productName: "Cilantro Bunch", quantity: 1, extendedPrice: 1, lineNumber: 1 }),

    // Account B's own canonical.
    ln("l_b_onion", "inv_b1", "ci_b_onion", { quantity: 50, extendedPrice: 25, lineNumber: 2 }),
    // Cross-boundary rows: B's invoice pointing at A's canonical, and A's at B's.
    ln("x_b_to_a", "inv_b1", "ci_beef", { quantity: 100, extendedPrice: 1, lineNumber: 3 }),
    ln("x_a_to_b", "inv_a3", "ci_b_onion", { quantity: 1, extendedPrice: 1000, lineNumber: 9 }),
  ]

  const skuMatches: SkuMatch[] = [
    // ci_sauce's two matches: m_sauce_1 was confirmed last, so it converts.
    { id: "m_sauce_1", accountId: A, canonicalIngredientId: "ci_sauce", vendorKey: "taught elsewhere", sku: "m_sauce_1", conversionFactor: 4, fromUnit: "LB", toUnit: "each", confirmedAt: d("2026-08-20") },
    { id: "m_beef", accountId: A, canonicalIngredientId: "ci_beef", vendorKey: "taught elsewhere", sku: "m_beef", conversionFactor: 1, fromUnit: "LB", toUnit: "lb", confirmedAt: d("2026-08-01") },
    { id: "m_sauce_2", accountId: A, canonicalIngredientId: "ci_sauce", vendorKey: "taught elsewhere", sku: "m_sauce_2", conversionFactor: 5, fromUnit: "LB", toUnit: "each", confirmedAt: d("2026-08-10") },
    { id: "m_b", accountId: B, canonicalIngredientId: "ci_b_onion", vendorKey: "taught elsewhere", sku: "m_b", conversionFactor: 2, fromUnit: "LB", toUnit: "lb", confirmedAt: d("2026-08-01") },
  ]

  const aliases: Alias[] = [
    { id: "a_rom", storeId: "st_a1", canonicalIngredientId: "ci_unpriced_alias", rawName: "Romaine Hearts", conversionFactor: 1, toUnit: "each", createdAt: d("2026-06-01") },
    // An older alias of the same canonical, store and name but for case: a_cil,
    // the newer, wins. (It sits before a_cil, so the old "later row wins" agreed.)
    { id: "a_cil_old", storeId: "st_a2", canonicalIngredientId: "ci_alias_only", rawName: "CILANTRO BUNCH", conversionFactor: 6, toUnit: "each", createdAt: d("2026-05-01") },
    { id: "a_cil", storeId: "st_a2", canonicalIngredientId: "ci_alias_only", rawName: "Cilantro Bunch", conversionFactor: 12, toUnit: "each", createdAt: d("2026-06-02") },
    { id: "a_parsley", storeId: "st_a2", canonicalIngredientId: "ci_alias_zero", rawName: "Parsley", conversionFactor: 0, toUnit: "bunch", createdAt: d("2026-06-03") },
    { id: "a_nocand", storeId: "st_a1", canonicalIngredientId: "ci_alias_nocand", rawName: "Nothing Sold As This", conversionFactor: 1, toUnit: "lb", createdAt: d("2026-06-04") },
    // An alias on a canonical that already has a cost: harmless either way.
    { id: "a_beef", storeId: "st_a1", canonicalIngredientId: "ci_beef", rawName: "Beef Chuck", conversionFactor: 1, toUnit: "lb", createdAt: d("2026-06-05") },
    // Unlinked alias.
    { id: "a_null", storeId: "st_a1", canonicalIngredientId: null, rawName: "Romaine Hearts Loose", conversionFactor: 1, toUnit: "each", createdAt: d("2026-06-06") },
    // Account B.
    { id: "a_b", storeId: "st_b1", canonicalIngredientId: "ci_b_onion", rawName: "Cilantro Bunch", conversionFactor: 1, toUnit: "each", createdAt: d("2026-06-07") },
  ]

  return { canonicals, invoices, lines, skuMatches, aliases }
}

/* ------------------------------------------------------------------------ */

function pick<T extends Record<string, unknown>>(row: T, select: Record<string, unknown> | undefined): Record<string, unknown> {
  if (!select) return { ...row }
  const out: Record<string, unknown> = {}
  for (const k of Object.keys(select)) {
    if (!(k in row)) throw new Error(`fake: unknown select field ${k}`)
    out[k] = row[k]
  }
  return out
}

function assertKeys(where: Record<string, unknown>, allowed: string[], what: string) {
  for (const k of Object.keys(where)) {
    if (!allowed.includes(k)) throw new Error(`fake ${what}: unsupported where key ${k}`)
  }
}

type Dir = "asc" | "desc"

/**
 * Compare by a list of (value, direction) keys, Postgres style: NULLS FIRST
 * for DESC, NULLS LAST for ASC. Rows equal on every key keep heap order.
 */
function sortBy<T>(rows: T[], keys: Array<[(r: T) => Date | string | number | null, Dir]>): T[] {
  const cmp = (a: Date | string | number | null, b: Date | string | number | null, dir: Dir) => {
    if (a === null && b === null) return 0
    if (a === null) return dir === "desc" ? -1 : 1
    if (b === null) return dir === "desc" ? 1 : -1
    const x = a instanceof Date ? a.getTime() : a
    const y = b instanceof Date ? b.getTime() : b
    const c = x < y ? -1 : x > y ? 1 : 0
    return dir === "desc" ? -c : c
  }
  return rows
    .map((r, i) => ({ r, i }))
    .sort((p, q) => {
      for (const [get, dir] of keys) {
        const c = cmp(get(p.r), get(q.r), dir)
        if (c !== 0) return c
      }
      return p.i - q.i
    })
    .map((p) => p.r)
}

/**
 * Apply a Prisma `orderBy` the costing reads use: a list of single-field
 * objects, `{ field: dir }` or, on lines, `{ invoice: { field: dir } }`. No
 * orderBy is heap order. Anything else throws.
 */
function applyOrderBy<T>(
  rows: T[],
  orderBy: unknown,
  field: (r: T, name: string, relation?: string) => Date | string | number | null,
): T[] {
  if (orderBy === undefined) return rows
  const list = Array.isArray(orderBy) ? orderBy : [orderBy]
  const keys: Array<[(r: T) => Date | string | number | null, Dir]> = list.map((o) => {
    const entries = Object.entries(o as Record<string, unknown>)
    if (entries.length !== 1) throw new Error("fake: orderBy entry must have one key")
    const [name, v] = entries[0]
    if (v === "asc" || v === "desc") return [(r: T) => field(r, name), v]
    const inner = Object.entries(v as Record<string, unknown>)
    // `{ sort: "desc", nulls: "last" }`: no line here has an undated bill, so the sort alone decides.
    const spec = inner[0]?.[1] as { sort?: unknown; nulls?: unknown } | undefined
    if (inner.length === 1 && spec?.nulls === "last" && (spec.sort === "asc" || spec.sort === "desc")) {
      return [(r: T) => field(r, inner[0][0], name), spec.sort]
    }
    if (inner.length !== 1 || (inner[0][1] !== "asc" && inner[0][1] !== "desc")) {
      throw new Error("fake: unsupported orderBy")
    }
    return [(r: T) => field(r, inner[0][0], name), inner[0][1] as Dir]
  })
  return sortBy(rows, keys)
}

function own<T extends object>(row: T, name: string): Date | string | number | null {
  if (!(name in row)) throw new Error(`fake: unknown orderBy field ${name}`)
  return (row as Record<string, Date | string | number | null>)[name]
}

/** Stable sort by invoiceDate DESC, NULLS FIRST (Postgres's default for DESC). */
function byDateDesc<T>(rows: T[], date: (r: T) => Date | null): T[] {
  return rows
    .map((r, i) => ({ r, i }))
    .sort((x, y) => {
      const a = date(x.r)
      const b = date(y.r)
      if (a === null && b === null) return x.i - y.i
      if (a === null) return -1
      if (b === null) return 1
      return b.getTime() - a.getTime() || x.i - y.i
    })
    .map((x) => x.r)
}

export type QueryLog = { name: string; round: number }

export function makeFakePrisma(db: FakeDb) {
  const log: QueryLog[] = []
  let round = 0
  let pending: Array<() => void> = []

  /** Hold a query until the next `pump` round. */
  function held<T>(name: string, run: () => T): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      pending.push(() => {
        log.push({ name, round })
        try {
          resolve(run())
        } catch (e) {
          reject(e)
        }
      })
    })
  }

  const invoiceById = new Map(db.invoices.map((i) => [i.id, i]))
  const canonicalById = new Map(db.canonicals.map((c) => [c.id, c]))

  type LineQuery = {
    where: Record<string, unknown>
    orderBy: unknown
    take?: number
    select: Record<string, unknown>
  }
  function findLines(args: LineQuery): Promise<Record<string, unknown>[]> {
    return held("InvoiceLineItem.findMany", () => {
    const w = args.where as {
      canonicalIngredientId?: string | null
      canonicalIngredient?: { accountId: string }
      invoice: {
        status: { in: string[] }
        storeId?: string | { in: string[] }
        accountId?: string
        invoiceDate?: { lte: Date }
      }
      productName?: { in: string[] }
      quantity?: { not: number }
    }
    assertKeys(args.where, ["canonicalIngredientId", "canonicalIngredient", "invoice", "productName", "quantity"], "invoiceLineItem")
    assertKeys(w.invoice, ["status", "storeId", "accountId", "invoiceDate"], "invoiceLineItem.invoice")
    const first = Array.isArray(args.orderBy) ? args.orderBy[0] : args.orderBy
    if (JSON.stringify(first) !== JSON.stringify({ invoice: { invoiceDate: { sort: "desc", nulls: "last" } } })) {
      throw new Error("fake: unexpected orderBy")
    }
    const rows = db.lines.filter((l) => {
      const i = invoiceById.get(l.invoiceId)!
      if (w.canonicalIngredientId === null) {
        if (l.canonicalIngredientId !== null) return false
      } else if (!matchesCanonicalFilter(l.canonicalIngredientId, w)) return false
      if (!w.invoice.status.in.includes(i.status)) return false
      const store = w.invoice.storeId
      if (typeof store === "string" && i.storeId !== store) return false
      if (typeof store === "object" && (i.storeId === null || !store.in.includes(i.storeId))) return false
      if (w.invoice.accountId !== undefined && i.accountId !== w.invoice.accountId) return false
      if (w.invoice.invoiceDate && !(i.invoiceDate && i.invoiceDate <= w.invoice.invoiceDate.lte)) return false
      if (w.quantity && l.quantity === w.quantity.not) return false
      return !w.productName || w.productName.in.includes(l.productName)
    })
    return applyOrderBy(rows, args.orderBy, (l, name, relation) =>
      relation === "invoice" ? own(invoiceById.get(l.invoiceId)!, name) : own(l, name),
    )
      .slice(0, args.take)
      .map((l) => {
        const i = invoiceById.get(l.invoiceId)!
        const invSel = (args.select.invoice as { select: Record<string, unknown> }).select
        const { invoice: _inv, ...rest } = args.select
        void _inv
        return {
          ...pick(l, rest),
          invoice: pick(i as unknown as Record<string, unknown>, invSel),
        }
      })
  })
  }

  const prisma = {
    canonicalIngredient: {
      findUnique: vi.fn((args: { where: { id: string }; select?: Record<string, unknown> }) =>
        held("CanonicalIngredient.findUnique", () => {
          assertKeys(args.where, ["id"], "canonicalIngredient")
          const row = canonicalById.get(args.where.id)
          return row ? pick(row, args.select) : null
        }),
      ),
      findMany: vi.fn((args: { where: Record<string, unknown>; select?: Record<string, unknown> }) =>
        held("CanonicalIngredient.findMany", () => {
          assertKeys(args.where, ["accountId"], "canonicalIngredient")
          return db.canonicals
            .filter((c) => c.accountId === args.where.accountId)
            .map((c) => pick(c, args.select))
        }),
      ),
    },

    ingredientSkuMatch: {
      findMany: vi.fn((args: { where: Record<string, unknown>; orderBy?: unknown; select?: Record<string, unknown> }) =>
        held("IngredientSkuMatch.findMany", () => {
          assertKeys(args.where, ["canonicalIngredientId", "canonicalIngredient"], "ingredientSkuMatch")
          const rows = db.skuMatches.filter((m) => matchesCanonicalFilter(m.canonicalIngredientId, args.where))
          return applyOrderBy(rows, args.orderBy, own).map((m) => pick(m, args.select))
        }),
      ),
    },

    ingredientAlias: {
      findMany: vi.fn((args: { where: Record<string, unknown>; orderBy?: unknown; select?: Record<string, unknown> }) =>
        held("IngredientAlias.findMany", () => {
          assertKeys(args.where, ["canonicalIngredientId", "canonicalIngredient"], "ingredientAlias")
          const rows = db.aliases.filter((a) => matchesCanonicalFilter(a.canonicalIngredientId, args.where))
          return applyOrderBy(rows, args.orderBy, own).map((a) => pick(a, args.select))
        }),
      ),
    },

    invoiceLineItem: {
      findFirst: vi.fn(async (args: LineQuery) => (await findLines({ ...args, take: 1 }))[0] ?? null),
      findMany: vi.fn(findLines),
    },

    $queryRaw: vi.fn((sql: { strings: readonly string[]; values: unknown[] }) =>
      held("$queryRaw", () => {
        const text = sql.strings.join("?")
        const [accountId, statuses] = sql.values as [string, string[]]
        const window = sql.values[sql.values.length - 1] as number
        // The window's ORDER BY: the full stated order, or (the old read) the
        // date alone, ties left in heap order. Anything else throws.
        const orderText = text.replace(/\s+/g, " ")
        const fullLineOrder = orderText.includes(
          'ORDER BY i."invoiceDate" DESC, i."createdAt" DESC, i."id" DESC, li."lineNumber" ASC, li."id" ASC )',
        )
        if (!fullLineOrder && !orderText.includes('ORDER BY i."invoiceDate" DESC )')) {
          throw new Error("fake: unexpected window order")
        }
        let ids: Set<string>
        if (/ARRAY\(\s*SELECT/i.test(text)) {
          const acct = sql.values[2] as string
          ids = new Set(db.canonicals.filter((c) => c.accountId === acct).map((c) => c.id))
        } else {
          ids = new Set(sql.values[2] as string[])
        }
        const joined = db.lines
          .map((l) => ({ l, i: invoiceById.get(l.invoiceId)! }))
          .filter(
            ({ l, i }) =>
              i.accountId === accountId &&
              statuses.includes(i.status) &&
              l.canonicalIngredientId !== null &&
              ids.has(l.canonicalIngredientId) &&
              l.quantity > 0 &&
              i.invoiceDate !== null,
          )
        const groups = new Map<string, typeof joined>()
        for (const j of joined) {
          const list = groups.get(j.l.canonicalIngredientId!) ?? []
          list.push(j)
          groups.set(j.l.canonicalIngredientId!, list)
        }
        const out: Record<string, unknown>[] = []
        for (const cid of [...groups.keys()].sort()) {
          const ranked = (
            fullLineOrder
              ? sortBy(groups.get(cid)!, [
                  [(j) => j.i.invoiceDate, "desc"],
                  [(j) => j.i.createdAt, "desc"],
                  [(j) => j.i.id, "desc"],
                  [(j) => j.l.lineNumber, "asc"],
                  [(j) => j.l.id, "asc"],
                ])
              : byDateDesc(groups.get(cid)!, (j) => j.i.invoiceDate)
          ).slice(0, window)
          for (const { l, i } of ranked) {
            out.push({
              canonicalIngredientId: cid,
              lineItemId: l.id,
              invoiceId: l.invoiceId,
              sku: l.sku,
              productName: l.productName,
              quantity: l.quantity,
              unit: l.unit,
              packSize: l.packSize,
              unitSize: l.unitSize,
              unitSizeUom: l.unitSizeUom,
              unitPrice: l.unitPrice,
              extendedPrice: l.extendedPrice,
              invoiceDate: i.invoiceDate,
              vendorName: i.vendorName,
              lineNumber: l.lineNumber,
              status: i.status,
              reviewReasons: i.reviewReasons,
            })
          }
        }
        return out
      }),
    ),
  }

  function matchesCanonicalFilter(canonicalId: string | null, where: Record<string, unknown>): boolean {
    if (canonicalId === null) return false
    const idFilter = where.canonicalIngredientId as string | { in: string[] } | undefined
    const byId = typeof idFilter === "string" ? { in: [idFilter] } : idFilter
    const byAccount = where.canonicalIngredient as { accountId: string } | undefined
    if (byId !== undefined && !byId.in.includes(canonicalId)) return false
    if (byAccount !== undefined) {
      assertKeys(byAccount as unknown as Record<string, unknown>, ["accountId"], "canonicalIngredient relation")
      if (canonicalById.get(canonicalId)?.accountId !== byAccount.accountId) return false
    }
    if (byId === undefined && byAccount === undefined) throw new Error("fake: unbounded read")
    return true
  }

  /**
   * Run `fn`, releasing held queries one round at a time. Every query issued
   * before a round is released belongs to it, so `rounds` is the chain depth.
   */
  async function pump<T>(fn: () => Promise<T>): Promise<{ value: T; rounds: number; log: QueryLog[] }> {
    log.length = 0
    round = 0
    let settled = false
    let value!: T
    let error: unknown = null
    const p = fn().then(
      (v) => {
        value = v
        settled = true
      },
      (e) => {
        error = e
        settled = true
      },
    )
    let rounds = 0
    for (let guard = 0; guard < 100 && !settled; guard++) {
      await new Promise((r) => setTimeout(r, 0))
      if (pending.length > 0) {
        round++
        rounds++
        const batch = pending
        pending = []
        batch.forEach((f) => f())
      }
    }
    await p
    if (error) throw error
    return { value, rounds, log: [...log] }
  }

  return { prisma, pump, log }
}

/**
 * A cost map as plain data, in insertion order, with Dates and undefined made
 * explicit, so two maps compare exactly (including key order and whether an
 * optional field is absent).
 */
export function describeCostMap(map: Map<string, Record<string, unknown>> | Map<string, object>): unknown[] {
  return [...map.entries()].map(([k, v]) => [
    k,
    Object.keys(v).map((f) => {
      const x = (v as Record<string, unknown>)[f]
      if (x instanceof Date) return [f, { $date: x.toISOString() }]
      if (x === undefined) return [f, "$undefined"]
      if (typeof x === "number" && !Number.isFinite(x)) return [f, { $number: String(x) }]
      if (Object.is(x, -0)) return [f, { $number: "-0" }]
      return [f, x]
    }),
  ])
}
