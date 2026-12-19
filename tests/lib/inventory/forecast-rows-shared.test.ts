// Decisions reads the menu item forecast twice: run-out's fortnight from
// today (`readRunOutForecastRows`, which "What will sell" also cuts from) and
// the food-cost forecast's week (`getFoodCostForecast`), which always sits
// inside it. Both go through `readForecastRows`; asked in one render they are
// one read, and each gets exactly the rows its own read returned.
import { beforeEach, describe, expect, it, vi } from "vitest"

const render = vi.hoisted(() => {
  const stores: Array<Map<string, unknown>> = []
  return { on: false, stores, reset: () => stores.forEach((s) => s.clear()) }
})
vi.mock("react", async (orig) => {
  const actual = await orig<typeof import("react")>()
  return {
    ...actual,
    cache: <A extends unknown[], R>(fn: (...a: A) => R) => {
      const memo = new Map<string, unknown>()
      render.stores.push(memo)
      return (...a: A): R => {
        if (!render.on) return fn(...a)
        const key = JSON.stringify(a)
        if (!memo.has(key)) memo.set(key, fn(...a))
        return memo.get(key) as R
      }
    },
  }
})

type W = Record<string, unknown>
const S = ["s1", "s2"]
const ACCOUNT_OF: Record<string, string> = { s1: "a1", s2: "a1", x1: "a2" }
const day = (n: number) => new Date(Date.parse("2026-12-18T00:00:00.000Z") + n * 86_400_000)

const rows = [...S, "x1"].flatMap((storeId, si) =>
  Array.from({ length: 20 }, (_, d) =>
    ["sku-a", "sku-b"].flatMap((otterItemSkuId) =>
      [0, 1].map((g) => ({
        storeId,
        otterItemSkuId,
        forecastDate: day(d - 2),
        predictedQty: 10 + si + d + g / 4,
        p10: g === 0 ? null : 8 + d,
        p90: 12 + d,
        generatedAt: new Date(Date.UTC(2026, 11, 10 + g)),
        reconciledQty: d % 3 === 0 ? 11 + d : null,
        reconciledAt: d % 3 === 0 ? new Date(Date.UTC(2026, 11, 12)) : null,
      })),
    ),
  ).flat(),
)

const calls: W[] = []
const pick = (row: W, select: W) => Object.fromEntries(Object.keys(select).map((k) => [k, row[k]]))

vi.mock("@/lib/prisma", () => ({
  prisma: {
    forecastMenuItem: {
      findMany: vi.fn(async ({ where, select }: { where: W; select: W }) => {
        calls.push(where)
        const acct = (where.store as { accountId: string }).accountId
        const ids = (where.storeId as { in: string[] }).in
        const f = where.forecastDate as { gte?: Date; lt?: Date; lte?: Date }
        return rows
          .filter(
            (r) =>
              ids.includes(r.storeId) &&
              ACCOUNT_OF[r.storeId] === acct &&
              (!f.gte || r.forecastDate >= f.gte) &&
              (!f.lt || r.forecastDate < f.lt) &&
              (!f.lte || r.forecastDate <= f.lte),
          )
          .map((r) => pick(r, select))
      }),
    },
  },
}))

import { readForecastRows } from "@/lib/inventory/forecast-depletion"

const byKey = <T,>(xs: T[]) => [...xs].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))

beforeEach(() => {
  calls.length = 0
  render.reset()
  render.on = false
})

describe("readForecastRows", () => {
  // Run-out: today + 14 days, UTC midnights. Food cost: the week from the
  // server's tomorrow, at a local-midnight instant (not a UTC midnight).
  const runOut = { storeIds: S, start: day(0), end: day(14) }
  const runOutOne = { storeIds: ["s2"], start: day(0), end: day(14) }
  const foodCost = { storeIds: S, start: new Date(day(1).getTime() + 8 * 3_600_000), end: new Date(day(8).getTime() + 8 * 3_600_000) }
  const asks = [runOut, runOutOne, foodCost]
  const read = (a: (typeof asks)[number]) => readForecastRows("a1", a.storeIds, a.start, a.end)

  it("the food-cost week is cut from run-out's fortnight: one read, each its own rows", async () => {
    const alone = await Promise.all(asks.map(read))
    expect(calls).toHaveLength(asks.length)
    calls.length = 0
    render.on = true
    const together = await Promise.all(asks.map(read))
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({ store: { accountId: "a1" }, forecastDate: { gte: day(0), lte: day(13) } })
    together.forEach((rs, i) => expect(byKey(rs)).toEqual(byKey(alone[i]!)))
    // The food-cost week: its UTC days [day(1), day(7)], both generations, with its band columns.
    expect(alone[2]!.length).toBe(2 * 7 * 2 * 2)
    expect(alone[2]!.every((r) => r.forecastDate >= day(1) && r.forecastDate <= day(7))).toBe(true)
    expect(alone[2]!.some((r) => r.p10 !== null && r.reconciledQty !== null)).toBe(true)
  })

  it("is the old `gte start, lt end` read, row for row", async () => {
    for (const a of asks) {
      const got = await read(a)
      const want = rows.filter(
        (r) =>
          a.storeIds.includes(r.storeId) &&
          r.forecastDate.toISOString().slice(0, 10) >= a.start.toISOString().slice(0, 10) &&
          r.forecastDate.toISOString().slice(0, 10) < a.end.toISOString().slice(0, 10),
      )
      expect(byKey(got)).toEqual(byKey(want))
    }
  })

  it("filters by the account: another account's store reads nothing", async () => {
    expect(await readForecastRows("a1", ["x1"], day(0), day(14))).toEqual([])
    for (const c of calls) expect(c.store).toEqual({ accountId: "a1" })
  })

  it("an empty window reads nothing", async () => {
    expect(await readForecastRows("a1", S, day(3), day(3))).toEqual([])
    expect(calls).toHaveLength(0)
  })
})
