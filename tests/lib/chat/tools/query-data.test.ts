/*
 * queryData builds its statement from allowlists. These pin the guarantees
 * the module note makes: the account filter is always there and bound, no
 * personal column exists, a money total is refused, names outside the
 * allowlist are rejected, and the statement runs read-only with a timeout.
 */
import { describe, it, expect, vi, beforeEach } from "vitest"

vi.mock("@/lib/prisma", () => ({ prisma: {} }))
vi.mock("@/lib/chat/owner-scope", () => ({
  assertOwnerOwnsStores: vi.fn(),
  listOwnerStores: vi.fn(),
  renderStoreListForPrompt: vi.fn(),
}))

import { assertOwnerOwnsStores } from "@/lib/chat/owner-scope"
import { DATASETS, buildQuery, datasetCatalog, queryData, repairArgs } from "@/lib/chat/tools/query-data"
import type { ChatToolContext } from "@/lib/chat/tools/types"

const scope = { accountId: "acct-A", storeIds: null, from: null, to: null }

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(assertOwnerOwnsStores).mockImplementation(async (_a, ids) => ids ?? ["s1"])
})

describe("date range filter is a half-open range on the raw column", () => {
  const range = { ...scope, from: new Date("2026-10-01T00:00:00Z"), to: new Date("2026-10-31T00:00:00Z") }
  const q = (dataset: "orders" | "ratings" | "waste_log" | "invoices" | "alerts") =>
    buildQuery({ dataset, aggregates: [{ fn: "count" }] }, range)

  it.each(["orders"] as const)("%s: no cast of the column", (d) => {
    const { sql, values } = q(d)
    expect(sql).toContain(`o."referenceTimeLocal" >= ?::date`)
    expect(sql).toContain(`o."referenceTimeLocal" < (?::date + 1)`)
    expect(sql).not.toMatch(/"referenceTimeLocal"::date/)
    expect(values).toContainEqual(range.from)
    expect(values).toContainEqual(range.to)
  })

  it.each([
    ["ratings", `r."reviewedAt"`],
    ["waste_log", `ad."occurredAt"`],
  ] as const)("%s: UTC column, bounds moved from Los Angeles midnight to UTC", (d, col) => {
    const { sql } = q(d)
    expect(sql).toContain(`${col} >= (?::date::timestamp`)
    expect(sql).toContain(`AT TIME ZONE 'America/Los_Angeles' AT TIME ZONE 'UTC'`)
    expect(sql).not.toMatch(new RegExp(`\\(${col.replace(/\./g, "\\.")} AT TIME ZONE 'UTC'`))
  })

  it("date-typed columns keep BETWEEN (already index-friendly)", () => {
    expect(q("invoices").sql).toContain(`v."invoiceDate"::date BETWEEN`)
    expect(q("alerts").sql).toContain(`a."occurredOn"::date BETWEEN`)
  })

  it("only the timestamp datasets declare a raw column", () => {
    const withRaw = Object.entries(DATASETS).filter(([, d]) => "dateRaw" in d).map(([n]) => n)
    expect(withRaw.sort()).toEqual(["decisions", "order_items", "order_modifiers", "orders", "ratings", "store_moves", "tvs", "waste_log"])
  })
})

describe("store moves and checks", () => {
  it("finds a move from either end of the store asked about", () => {
    const sql = buildQuery({ dataset: "store_moves" } as never, { accountId: "acc", storeIds: ["glendale"], from: null, to: null })
    expect(sql.sql).toContain('(mv."fromStoreId" IN (?) OR mv."toStoreId" IN (?))')
    expect(sql.values).toEqual(["acc", "glendale", "glendale", 51])
  })

  it("finds the receiving store by the short name rows come back with", () => {
    const sql = buildQuery({ dataset: "store_moves", filters: [{ column: "toStore", op: "eq", value: "Van Nuys" }] } as never, { accountId: "acc", storeIds: null, from: null, to: null })
    expect(sql.sql).toContain('strpos(lower(d."name"::text), lower(?)) > 0')
    expect(sql.values).toContain("Van Nuys")
  })

  it("never reads 0 minutes late off a check the app closed itself", () => {
    expect(DATASETS.check_submissions.columns.lateMinutes.sql).toContain('WHEN c."autoClosed" THEN NULL')
    expect(DATASETS.check_submissions.columns.result.sql).toContain("'missed'")
  })
})

describe("buildQuery", () => {
  it("always binds the account, and counts modifiers by name", () => {
    const q = buildQuery(
      {
        dataset: "order_modifiers",
        groupBy: ["modifier"],
        aggregates: [{ fn: "count" }],
        filters: [{ column: "modifier", op: "contains", value: "onion" }],
        orderBy: [{ column: "count", dir: "desc" }],
        limit: 10,
      },
      { ...scope, storeIds: ["s1"], from: new Date("2026-10-01T00:00:00Z"), to: new Date("2026-10-31T00:00:00Z") },
    )
    expect(q.text).toContain(`s."accountId" = $1`)
    expect(q.values[0]).toBe("acct-A")
    expect(q.values).toContain("onion")
    expect(q.values).toContain("s1")
    expect(q.sql).toMatch(/GROUP BY m\."name"/)
    expect(q.text).toMatch(/LIMIT \$\d+$/)
    // One more than asked, to know whether the list was cut.
    expect(q.values[q.values.length - 1]).toBe(11)
    // No value is ever spliced into the text.
    expect(q.sql).not.toContain("onion")
  })

  it("refuses a sum or average of a money column", () => {
    expect(() => buildQuery({ dataset: "orders", aggregates: [{ fn: "sum", column: "total" }] }, scope)).toThrow(/refused/)
    expect(() => buildQuery({ dataset: "invoices", aggregates: [{ fn: "avg", column: "total" }] }, scope)).toThrow(/refused/)
    expect(() => buildQuery({ dataset: "orders", aggregates: [{ fn: "max", column: "total" }] }, scope)).not.toThrow()
  })

  it("rejects names outside the allowlist, including injection attempts", () => {
    expect(() => buildQuery({ dataset: "orders", columns: ["customerName"] }, scope)).toThrow(/unknown column/)
    expect(() => buildQuery({ dataset: "orders", columns: [`total" FROM "User" --`] }, scope)).toThrow(/unknown column/)
    expect(() => buildQuery({ dataset: "orders", columns: ["total"], orderBy: [{ column: "platform" }] }, scope)).toThrow(/orderBy/)
  })

  it("refuses groupBy without an aggregate, and buckets timestamps by LA day", () => {
    expect(() => buildQuery({ dataset: "ratings", groupBy: ["platform"] }, scope)).toThrow(/groupBy needs/)
    const q = buildQuery({ dataset: "ratings", groupBy: ["day"], aggregates: [{ fn: "count" }] }, scope)
    expect(q.sql).toContain(`AT TIME ZONE 'UTC' AT TIME ZONE 'America/Los_Angeles'`)
  })

  it("has no personal columns in any dataset", () => {
    const all = Object.values(DATASETS).flatMap((d) => [...Object.keys(d.columns), ...Object.values(d.columns).map((c) => c.sql)])
    for (const banned of ["customerName", "email", "phone", "pin", "deliveryAddress", "pdfBlob", "rawExtraction", "photo"]) {
      expect(all.some((x) => x.toLowerCase().includes(banned.toLowerCase())), banned).toBe(false)
    }
  })

  it("lists every dataset for describeSchema", () => {
    expect(datasetCatalog().map((d) => d.dataset)).toEqual(Object.keys(DATASETS))
  })
})

describe("queryData.execute", () => {
  function ctxWith(rows: unknown[]) {
    const tx = { $executeRawUnsafe: vi.fn(), $queryRaw: vi.fn().mockResolvedValue(rows) }
    const prisma = { $transaction: vi.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)) }
    return { tx, ctx: { ownerId: "u1", accountId: "acct-A", prisma: prisma as never } as ChatToolContext }
  }

  it("runs read-only with a timeout, rounds numbers and reports truncation", async () => {
    const { tx, ctx } = ctxWith([
      { vendor: "Sysco", count: BigInt(4) },
      { vendor: "IFS", count: 2 },
    ])
    const out = await queryData.execute(
      { dataset: "invoices", groupBy: ["vendor"], aggregates: [{ fn: "count" }], limit: 1 },
      ctx,
    )
    expect(tx.$executeRawUnsafe.mock.calls.map((c) => c[0])).toEqual([
      "SET TRANSACTION READ ONLY",
      "SET LOCAL statement_timeout = 5000",
    ])
    expect(out.rows).toEqual([{ vendor: "Sysco", count: 4 }])
    expect(out.truncated).toBe(true)
  })

  it("needs a date range for the order datasets and checks store ownership", async () => {
    const { ctx } = ctxWith([])
    await expect(queryData.execute({ dataset: "orders" }, ctx)).rejects.toThrow(/needs a dateRange/)
    await queryData.execute({ dataset: "ratings", storeIds: ["s9"] }, ctx)
    expect(assertOwnerOwnsStores).toHaveBeenCalledWith("acct-A", ["s9"])
  })
})

describe("near misses are repaired, not thrown at the owner", () => {
  it("the 2026-12-22 failure: an id nobody defined and a sort on an unlisted column", () => {
    const { args, notes } = repairArgs({
      dataset: "invoices",
      columns: ["id", "vendor_name", "date", "amount", "poNumber"],
      orderBy: [{ column: "status", dir: "desc" }],
    })
    expect(args.columns).toEqual(["invoiceId", "vendor", "day", "total", "status"])
    expect(notes).toEqual(["This dataset has no poNumber."])
    expect(() => buildQuery(args, scope)).not.toThrow()
  })

  it("names an item the dataset's own way", () => {
    const { args } = repairArgs({ dataset: "order_items", groupBy: ["item_name"], filters: [{ column: "Item Name", op: "contains", value: "sauce" }] })
    expect(args.groupBy).toEqual(["item"])
    expect(args.filters?.[0].column).toBe("item")
    expect(args.aggregates).toEqual([{ fn: "count" }])
  })

  it("never drops what would change the answer, and never reaches past the allowlist", () => {
    const run = (a: Parameters<typeof repairArgs>[0]) => () => buildQuery(repairArgs(a).args, scope)
    expect(run({ dataset: "orders", filters: [{ column: "customerName", op: "eq", value: "x" }] })).toThrow(/unknown column/)
    expect(run({ dataset: "orders", orderBy: [{ column: "customerEmail" }] })).toThrow(/orderBy/)
    expect(run({ dataset: "orders", groupBy: ["constructor"] })).toThrow(/unknown column/)
    expect(run({ dataset: "orders", aggregates: [{ fn: "sum", column: "amount" }] })).toThrow(/refused/)
  })

  it("lists every dataset's columns in its own description", () => {
    for (const [name, ds] of Object.entries(DATASETS)) {
      expect(queryData.description).toContain(`${name}${"needsRange" in ds ? "*" : ""}(`)
    }
  })
})

describe("refused invoices", () => {
  const sqlFor = (filters: Parameters<typeof buildQuery>[0]["filters"]) =>
    buildQuery({ dataset: "invoices", aggregates: [{ fn: "count" }], filters }, { accountId: "acc", storeIds: null, from: null, to: null }).sql
  const rule = `<> 'REJECTED'`

  it("stay out unless the question names them", () => {
    expect(sqlFor([])).toContain(rule)
    expect(sqlFor([{ column: "status", op: "neq", value: "PENDING" }])).toContain(rule)
    expect(sqlFor([{ column: "status", op: "eq", value: "REJECTED" }])).not.toContain(rule)
  })
})
