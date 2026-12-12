// loadLaborTrend takes its two sales maps as values OR promises. Given the same
// maps either way it must return the same weeks, and given promises it must
// start the Harri fold before the sales have arrived (the waterfall the
// promise form exists to remove).

import { describe, it, expect, vi, beforeEach } from "vitest"

vi.mock("@/lib/prisma", () => ({ prisma: {} }))
vi.mock("@/lib/cache/cached", async (orig) => ({
  ...(await orig<typeof import("@/lib/cache/cached")>()),
  cached: vi.fn(async (_k: string, _t: number, _tags: string[], fn: () => unknown) => fn()),
}))
vi.mock("@/lib/account-stores", () => ({
  getScopedStores: vi.fn(async (_a: string, storeId: string | null) =>
    [
      { id: "s1", name: "Hollywood" },
      { id: "s2", name: "Glendale" },
    ].filter((s) => storeId === null || s.id === storeId),
  ),
}))
vi.mock("@/lib/harri-position-rows", () => ({ loadHarriPositionRows: vi.fn() }))
vi.mock("@/lib/counter/labor-cost", () => ({ loadLaborCost: vi.fn() }))

import { loadHarriPositionRows } from "@/lib/harri-position-rows"
import { loadLaborCost } from "@/lib/counter/labor-cost"
import { loadLaborTrend } from "@/lib/counter/labor-week"
import { isoDay, trailingWeeks } from "@/lib/counter/date-range"
import { addDays } from "date-fns/addDays"

const endingOn = new Date(2026, 10, 18) // a Wednesday: the last week is partial
const WEEKS = 3
const windows = trailingWeeks(endingOn, WEEKS)
const days: string[] = []
for (const w of windows) for (let i = 0; i < w.days; i++) days.push(isoDay(addDays(w.start, i)))

const salesByDay = new Map<string, number>(days.map((d, i) => [d, 4000 + i * 37.25]))
const salesByStoreDay = new Map<string, Map<string, number>>([
  ["s1", new Map(days.map((d, i) => [d, 2500 + i * 11.5]))],
  ["s2", new Map(days.map((d, i) => [d, 1500 + i * 25.75]))],
])

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(loadHarriPositionRows).mockResolvedValue(
    days.map((d, i) => ({
      storeId: i % 2 ? "s1" : "s2",
      date: new Date(`${d}T00:00:00.000Z`),
      actualSeconds: 3600 * (40 + i),
    })) as never,
  )
  vi.mocked(loadLaborCost).mockResolvedValue({
    stores: {
      s1: {
        storeId: "s1",
        byDay: Object.fromEntries(days.slice(1).map((d, i) => [d, { amount: 700 + i * 3.1 }])),
        // A day s1 sold on with no labor reading: its sales leave the denominator.
        missingDays: [days[0]],
      },
      s2: {
        storeId: "s2",
        byDay: Object.fromEntries(days.map((d, i) => [d, { amount: 450 + i * 2.2 }])),
        missingDays: [],
      },
    },
  } as never)
})

const base = { storeId: null, accountId: "acct-A", weeks: WEEKS, endingOn }

describe("loadLaborTrend", () => {
  it("returns the same weeks for promised sales as for sales handed over as values", async () => {
    const fromValues = await loadLaborTrend({ ...base, salesByDay, salesByStoreDay })
    const fromPromises = await loadLaborTrend({
      ...base,
      salesByDay: Promise.resolve(salesByDay),
      salesByStoreDay: Promise.resolve(salesByStoreDay),
    })
    expect(fromValues).toHaveLength(WEEKS)
    expect(fromValues.every((w) => w.sales !== null && w.cost > 0 && w.hours > 0)).toBe(true)
    expect(fromPromises).toEqual(fromValues)
  })

  it("starts the Harri fold before the sales arrive", async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const run = loadLaborTrend({
      ...base,
      salesByDay: gate.then(() => salesByDay),
      salesByStoreDay: gate.then(() => salesByStoreDay),
    })
    // Let the store lookup and the fold's reads get going.
    for (let i = 0; i < 5; i++) await Promise.resolve()
    expect(loadHarriPositionRows).toHaveBeenCalledTimes(1)
    expect(loadLaborCost).toHaveBeenCalledTimes(1)
    release()
    expect(await run).toEqual(await loadLaborTrend({ ...base, salesByDay, salesByStoreDay }))
  })

  it("a rejected sales promise rejects the trend", async () => {
    const boom = Promise.reject(new Error("sales down"))
    await expect(
      loadLaborTrend({ ...base, salesByDay: boom, salesByStoreDay: boom.then(() => salesByStoreDay) }),
    ).rejects.toThrow("sales down")
  })
})
