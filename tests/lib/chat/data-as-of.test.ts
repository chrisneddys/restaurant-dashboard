/*
 * "Data as of" is read from the newest SUCCESS JobRun for the sync jobs that
 * write a table, not from MAX(col) over the table. Sources that people or
 * other code also write (invoices, cogs) and sources with no job keep the
 * table read, and a source with no SUCCESS run yet falls back to it.
 */
import { describe, it, expect, vi, beforeEach } from "vitest"

const findFirst = vi.fn()
const queryRaw = vi.fn()
vi.mock("@/lib/prisma", () => ({
  prisma: { jobRun: { findFirst: (a: unknown) => findFirst(a) }, $queryRaw: (...a: unknown[]) => queryRaw(...a) },
}))
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn() } }))

async function load() {
  vi.resetModules()
  return import("@/lib/chat/data-as-of")
}

beforeEach(() => {
  findFirst.mockReset()
  queryRaw.mockReset()
})

describe("asOfForTool from JobRun", () => {
  it("uses the newest SUCCESS completedAt of the source's job, never touching the table", async () => {
    findFirst.mockResolvedValue({ completedAt: new Date("2026-11-20T08:00:00Z") })
    const { asOfForTool } = await load()
    expect(await asOfForTool("getDailySales")).toBe("2026-11-20T08:00:00.000Z")
    expect(findFirst).toHaveBeenCalledWith({
      where: { jobName: "otter.metrics.sync", status: { in: ["SUCCESS"] }, completedAt: { not: null } },
      orderBy: { startedAt: "desc" },
      select: { completedAt: true },
    })
    expect(queryRaw).not.toHaveBeenCalled()
  })

  it("takes the newest across a source with two jobs (orders sync + drain)", async () => {
    findFirst.mockImplementation(async ({ where }) =>
      where.jobName === "otter.orders.sync"
        ? { completedAt: new Date("2026-11-20T04:00:00Z") }
        : { completedAt: new Date("2026-11-19T04:00:00Z") },
    )
    const { asOfForTool } = await load()
    expect(await asOfForTool("getOrderById")).toBe("2026-11-20T04:00:00.000Z")
  })

  it("falls back to MAX(column) when no SUCCESS run exists", async () => {
    findFirst.mockResolvedValue(null)
    queryRaw.mockResolvedValue([{ max: new Date("2026-11-18T00:00:00Z") }])
    const { asOfForTool } = await load()
    expect(await asOfForTool("getHourlyTrend")).toBe("2026-11-18T00:00:00.000Z")
  })

  it.each(["searchInvoices", "getCogsByItem", "getMenuItemForecast", "getAlerts"])(
    "%s keeps the table read",
    async (tool) => {
      queryRaw.mockResolvedValue([{ max: new Date("2026-11-17T00:00:00Z") }])
      const { asOfForTool } = await load()
      expect(await asOfForTool(tool)).toBe("2026-11-17T00:00:00.000Z")
      expect(findFirst).not.toHaveBeenCalled()
    },
  )

  it.each(["getRevenueForecast", "getCashPositionForecast"])(
    "%s's stamp moves with the hourly orders, which move today's figure",
    async (tool) => {
      findFirst.mockResolvedValue({ completedAt: new Date("2026-11-20T22:00:00Z") })
      queryRaw.mockResolvedValue([{ max: new Date("2026-11-20T11:00:00Z") }])
      const { maxAsOfForTools } = await load()
      expect(await maxAsOfForTools([tool])).toBe("2026-11-20T22:00:00.000Z")
    },
  )

  it("returns null for an unstamped tool and for a failed read", async () => {
    const { asOfForTool } = await load()
    expect(await asOfForTool("listStores")).toBeNull()
    findFirst.mockRejectedValue(new Error("down"))
    expect(await asOfForTool("getDailySales")).toBeNull()
  })

  it("getPnlSummary's stamp moves when COGS, Harri labour or store settings move, not only Otter", async () => {
    // Otter and Harri from JobRun; COGS and settings from the table read.
    findFirst.mockImplementation(async ({ where }) =>
      where.jobName === "harri-labor-sync"
        ? { completedAt: new Date("2026-11-20T06:00:00Z") }
        : { completedAt: new Date("2026-11-20T04:00:00Z") },
    )
    queryRaw.mockImplementation(async (sql: { sql?: string; strings?: string[] }) => {
      const text = JSON.stringify(sql)
      if (text.includes("DailyCogsItem")) return [{ max: new Date("2026-11-20T05:00:00Z") }]
      if (text.includes("StoreFixedExpense")) return [{ max: new Date("2026-11-20T07:30:00Z") }]
      return [{ max: null }]
    })
    const { maxAsOfForTools, asOfForTool } = await load()
    // A rent edit at 07:30 is newer than every sync, so it is the key.
    expect(await maxAsOfForTools(["getPnlSummary"])).toBe("2026-11-20T07:30:00.000Z")
    // Shown to the owner: the oldest SYNCED source (Otter 04:00), not the rent edit.
    expect(await asOfForTool("getPnlSummary")).toBe("2026-11-20T04:00:00.000Z")
    const jobs = findFirst.mock.calls.map((c) => c[0].where.jobName).sort()
    expect(jobs).toEqual(["harri-labor-sync", "otter.metrics.sync"])
    const texts = queryRaw.mock.calls.map((c) => JSON.stringify(c[0]))
    expect(texts.some((t) => t.includes("DailyCogsItem"))).toBe(true)
    // One read for settings, across Store and StoreFixedExpense together.
    const settings = texts.filter((t) => t.includes("StoreFixedExpense"))
    expect(settings).toHaveLength(1)
    expect(settings[0]).toContain('\\"Store\\"')
  })

  it("moves the key when an alert is answered or a price is typed, past the memo (#495)", async () => {
    let edited = new Date("2026-11-20T01:00:00Z")
    queryRaw.mockImplementation(async (sql: unknown) => {
      const text = JSON.stringify(sql)
      return [{ max: text.includes("acknowledgedAt") || text.includes("CanonicalIngredient") ? edited : new Date("2026-11-19T00:00:00Z") }]
    })
    const { maxAsOfForTools, asOfForTool } = await load()
    for (const tool of ["getAlerts", "getIngredientPrice", "getIngredientPrices"]) {
      edited = new Date("2026-11-20T01:00:00Z")
      expect(await maxAsOfForTools([tool])).toBe("2026-11-20T01:00:00.000Z")
      edited = new Date("2026-11-20T01:00:30Z")
      expect(await maxAsOfForTools([tool])).toBe("2026-11-20T01:00:30.000Z")
      // What is shown is still when the alerts or bills last came in.
      expect(await asOfForTool(tool)).toBe("2026-11-19T00:00:00.000Z")
    }
  })

  it("getOperationalCosts is stamped by store settings, not the Otter rollup", async () => {
    queryRaw.mockResolvedValue([{ max: new Date("2026-11-19T12:00:00Z") }])
    const { asOfForTool } = await load()
    expect(await asOfForTool("getOperationalCosts")).toBe("2026-11-19T12:00:00.000Z")
    expect(findFirst).not.toHaveBeenCalled()
  })

  it("maxAsOfForTools returns the newest across sources, one read per source", async () => {
    findFirst.mockImplementation(async ({ where }) =>
      where.jobName === "otter.hourly.sync"
        ? { completedAt: new Date("2026-11-20T09:00:00Z") }
        : { completedAt: new Date("2026-11-20T04:00:00Z") },
    )
    const { maxAsOfForTools } = await load()
    expect(await maxAsOfForTools(["getDailySales", "compareSales", "getHourlyTrend"])).toBe(
      "2026-11-20T09:00:00.000Z",
    )
    expect(findFirst).toHaveBeenCalledTimes(2)
  })

  it("fresh reads past the five-minute memo and replaces it (the brief's after-sync rebuild)", async () => {
    findFirst.mockResolvedValue({ completedAt: new Date("2026-11-20T04:00:00Z") })
    const { maxAsOfForTools } = await load()
    expect(await maxAsOfForTools(["getDailySales"])).toBe("2026-11-20T04:00:00.000Z")
    findFirst.mockResolvedValue({ completedAt: new Date("2026-11-20T08:00:00Z") })
    // Memoised: the sync that just landed is not seen...
    expect(await maxAsOfForTools(["getDailySales"])).toBe("2026-11-20T04:00:00.000Z")
    // ...unless asked fresh, and the fresh reading is what the memo then holds.
    expect(await maxAsOfForTools(["getDailySales"], { fresh: true })).toBe("2026-11-20T08:00:00.000Z")
    expect(await maxAsOfForTools(["getDailySales"])).toBe("2026-11-20T08:00:00.000Z")
  })
})
