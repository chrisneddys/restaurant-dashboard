// The curve and the schedule gap share one read when both are asked for the
// same day in one render (`staffing-curve.ts`, "One read for the curve and the
// gap"). These tests prove the shared read returns the SAME curve and the SAME
// gap as each loader's own reads, and that the curve alone still reads only
// its day.
import { beforeEach, describe, expect, it, vi } from "vitest"

// A render's `cache`: one value per "request", reset in `beforeEach`.
let request = 0
vi.mock("react", async (orig) => {
  const actual = await orig<typeof import("react")>()
  return {
    ...actual,
    cache: <T extends (...a: never[]) => unknown>(fn: T) => {
      let v: unknown
      let seen = -1
      return ((...a: never[]) => {
        if (seen !== request) {
          v = fn(...a)
          seen = request
        }
        return v
      }) as T
    },
  }
})

// Redis: every key misses unless a test puts it in `saved`.
const saved = new Map<string, unknown>()
const cachedKeys: string[] = []
vi.mock("@/lib/cache/cached", () => ({
  stableKey: (o: unknown) => JSON.stringify(o),
  cached: async (key: string, _ttl: number, _tags: string[], load: () => Promise<unknown>) => {
    cachedKeys.push(key)
    // Two Redis round trips' worth of delay, so the loaders interleave as
    // they would against a real cache.
    await new Promise((r) => setTimeout(r, 1))
    if (saved.has(key)) return saved.get(key)
    return load()
  },
}))
// The versions: constant here (`staffing-curve-saved.test.ts` covers them).
vi.mock("@/lib/cache/closed-range", async (orig) => ({
  ...(await orig<typeof import("@/lib/cache/closed-range")>()),
  closedRangeVersion: async () => "0.v",
  decisionsGeneration: async () => "0",
}))

vi.mock("@/lib/account-stores", () => ({
  getScopedStores: async (accountId: string, storeId: string | null) => {
    const all = accountId === "acct" ? [{ id: "s1" }, { id: "s2" }] : []
    return storeId === null ? all : all.filter((s) => s.id === storeId)
  },
}))

const d = (ymd: string) => new Date(`${ymd}T00:00:00.000Z`)
const t = (h: number) => new Date(Date.UTC(1970, 0, 1, h))

const SHIFTS = [
  { storeId: "s1", date: d("2026-08-26"), startTime: t(9), endTime: t(17), isVirtual: false },
  { storeId: "s1", date: d("2026-08-27"), startTime: t(9), endTime: t(17), isVirtual: false },
  { storeId: "s1", date: d("2026-08-27"), startTime: t(17), endTime: t(1), isVirtual: false },
  // A virtual slot on the curve's day: not a person on the floor.
  { storeId: "s1", date: d("2026-08-27"), startTime: t(18), endTime: t(23), isVirtual: true },
  { storeId: "s2", date: d("2026-08-27"), startTime: t(12), endTime: t(20), isVirtual: false },
  // A later day scheduled ONLY by a virtual slot: still scheduled for the gap.
  { storeId: "s2", date: d("2026-08-29"), startTime: t(10), endTime: t(14), isVirtual: true },
  { storeId: "s1", date: d("2026-08-30"), startTime: t(10), endTime: t(14), isVirtual: false },
  // Another account's store, which no query may see.
  { storeId: "other", date: d("2026-08-27"), startTime: t(0), endTime: t(23), isVirtual: false },
]

const f = (storeId: string, day: string, hourBucket: number, predictedOrders: number, gen: string) => ({
  storeId,
  forecastDate: d(day),
  hourBucket,
  predictedOrders,
  generatedAt: new Date(`${gen}T06:00:00.000Z`),
})
const FORECASTS = [
  f("s1", "2026-08-26", 20, 99, "2026-08-25"),
  // Two generations of the curve's day; the newer must win.
  f("s1", "2026-08-27", 20, 50, "2026-08-25"),
  f("s1", "2026-08-27", 20, 38.4, "2026-08-26"),
  f("s1", "2026-08-27", 21, 36.1, "2026-08-26"),
  f("s1", "2026-08-27", 3, 0, "2026-08-26"),
  f("s2", "2026-08-27", 20, 12.5, "2026-08-26"),
  f("s2", "2026-08-28", 19, 20, "2026-08-25"),
  f("s2", "2026-08-28", 19, 22, "2026-08-26"),
  f("s1", "2026-08-29", 12, 7, "2026-08-26"),
  f("s1", "2026-08-30", 12, 9, "2026-08-26"),
  // A later forecast day with no schedule at all.
  f("s1", "2026-09-02", 18, 30, "2026-08-26"),
  f("s2", "2026-09-02", 18, 11, "2026-08-26"),
  f("other", "2026-08-27", 20, 1000, "2026-08-26"),
]

type Where = {
  storeId: { in: string[] }
  date?: { gte: Date; lte?: Date }
  isVirtual?: boolean
}
const within = (v: Date, b: { gte: Date; lte?: Date }) =>
  v.getTime() >= b.gte.getTime() && (b.lte === undefined || v.getTime() <= b.lte.getTime())
const pick = <R extends Record<string, unknown>>(row: R, select: Record<string, boolean>) =>
  Object.fromEntries(Object.keys(select).map((k) => [k, row[k]]))

const shiftFind = vi.fn(async ({ where, select }: { where: Where; select: Record<string, boolean> }) =>
  SHIFTS.filter(
    (s) =>
      where.storeId.in.includes(s.storeId) &&
      within(s.date, where.date!) &&
      (where.isVirtual === undefined || s.isVirtual === where.isVirtual),
  ).map((s) => pick(s, select)),
)
// The forecast read is `DISTINCT ON` in Postgres: stand in for it with the
// database's own rule, written out here (not `newestGenerationPerHour`): of
// each (store, date, hour), the row with the greatest `generatedAt`, ordered
// by store, date, hour. Parameters: account, the store ids, the day.
const ACCOUNT_OF: Record<string, string> = { s1: "acct", s2: "acct", other: "acct2" }
const ymd = (x: Date) => x.toISOString().slice(0, 10)
const forecastRaw = vi.fn(async (q: { text: string; values: unknown[] }) => {
  const [account, ...rest] = q.values as string[]
  const day = rest[rest.length - 1]
  const ids = rest.slice(0, -1)
  const onDay = /"forecastDate" = \$\d+::date/.test(q.text)
  const rows = FORECASTS.filter(
    (r) =>
      ACCOUNT_OF[r.storeId] === account &&
      ids.includes(r.storeId) &&
      (onDay ? ymd(r.forecastDate) === day : ymd(r.forecastDate) >= day),
  )
  const newest = new Map<string, (typeof FORECASTS)[number]>()
  for (const r of rows) {
    const k = `${r.storeId}|${ymd(r.forecastDate)}|${r.hourBucket}`
    const held = newest.get(k)
    if (!held || r.generatedAt > held.generatedAt) newest.set(k, r)
  }
  return [...newest.values()]
    .sort(
      (a, b) =>
        a.storeId.localeCompare(b.storeId) ||
        a.forecastDate.getTime() - b.forecastDate.getTime() ||
        a.hourBucket - b.hourBucket,
    )
    .map((r) => ({ ...r }))
})
const forecastFind = forecastRaw
vi.mock("@/lib/prisma", () => ({
  prisma: {
    harriShift: { findMany: (a: never) => shiftFind(a) },
    $queryRaw: (q: never) => forecastRaw(q),
  },
}))

import { loadScheduleGap, loadStaffingCurve } from "@/lib/counter/staffing-curve"

// Local midnight, as the Labor adapter builds `nextDay`.
const DAY = new Date(2026, 7, 27)
const queries = () => shiftFind.mock.calls.length + forecastFind.mock.calls.length

beforeEach(() => {
  request++
  saved.clear()
  cachedKeys.length = 0
  shiftFind.mockClear()
  forecastFind.mockClear()
})

async function separately(storeId: string | null) {
  request++
  const curve = await loadStaffingCurve({ date: DAY, storeId, accountId: "acct" })
  request++
  const gap = await loadScheduleGap({ storeId, accountId: "acct", from: DAY })
  request++
  return { curve, gap }
}

describe("the curve and the gap in one render", () => {
  for (const storeId of [null, "s1", "s2"]) {
    it(`return the same figures as their own reads (storeId ${storeId}), in 2 queries, not 4`, async () => {
      const alone = await separately(storeId)
      expect(queries()).toBe(4)

      shiftFind.mockClear()
      forecastFind.mockClear()
      const [curve, gap] = await Promise.all([
        loadStaffingCurve({ date: DAY, storeId, accountId: "acct" }),
        loadScheduleGap({ storeId, accountId: "acct", from: DAY }),
      ])
      expect(queries()).toBe(2)
      expect(curve).toEqual(alone.curve)
      expect(gap).toEqual(alone.gap)
    })
  }

  it("the curve is called first and still shares the gap's read", async () => {
    const curveP = loadStaffingCurve({ date: DAY, storeId: null, accountId: "acct" })
    const gapP = loadScheduleGap({ storeId: null, accountId: "acct", from: DAY })
    await Promise.all([curveP, gapP])
    expect(queries()).toBe(2)
  })

  it("the figures are the measured ones: virtual slots and later days handled as before", async () => {
    const [curve, gap] = await Promise.all([
      loadStaffingCurve({ date: DAY, storeId: null, accountId: "acct" }),
      loadScheduleGap({ storeId: null, accountId: "acct", from: DAY }),
    ])
    // 20h: s1's 17→1 and s2's 12→20 (the virtual 18→23 is not counted);
    // demand is s1's NEWER 38.4 plus s2's 12.5, not the older 50.
    const at20 = curve!.hours.find((h) => h.hour === 20)!
    expect(at20.scheduled).toBe(1)
    expect(at20.demand).toBeCloseTo(50.9)
    const at19 = curve!.hours.find((h) => h.hour === 19)!
    expect(at19.scheduled).toBe(2)
    // 08-26 is before the day; 08-27, 08-29 (virtual only) and 08-30 have a
    // schedule; 08-28 and 09-02 do not.
    expect(gap).toEqual([
      { date: "2026-08-28", forecastOrders: 22 },
      { date: "2026-09-02", forecastOrders: 41 },
    ])
    // Another account's rows never appear: every query is scoped to s1, s2,
    // and the forecast read to the account as well.
    for (const c of shiftFind.mock.calls) {
      expect(c[0].where.storeId.in.sort()).toEqual(["s1", "s2"])
    }
    for (const c of forecastRaw.mock.calls) {
      expect(c[0].values).toEqual(["acct", "s1", "s2", "2026-08-27"])
      expect(c[0].text).toContain(`JOIN "Store" s ON s.id = f."storeId"`)
      expect(c[0].text).toContain(`s."accountId" = $1`)
    }
  })
})

describe("the curve on its own", () => {
  it("reads only its day, with its own filters (store page, phone)", async () => {
    const curve = await loadStaffingCurve({ date: DAY, storeId: "s1", accountId: "acct" })
    expect(curve).not.toBeNull()
    expect(queries()).toBe(2)
    const shiftWhere = shiftFind.mock.calls[0][0].where
    expect(shiftWhere.isVirtual).toBe(false)
    expect(shiftWhere.date).toEqual({ gte: d("2026-08-27"), lte: new Date("2026-08-27T23:59:59.000Z") })
    const q = forecastRaw.mock.calls[0][0]
    expect(q.text).toMatch(/"forecastDate" = \$\d+::date/)
    expect(q.values).toEqual(["acct", "s1", "2026-08-27"])
  })

  it("reads only its day when the gap's answer comes from Redis", async () => {
    const alone = await separately(null)
    shiftFind.mockClear()
    forecastFind.mockClear()
    const gapKey = cachedKeys.find((k) => k.includes(":labor:schedgap:"))!
    expect(gapKey).toContain(JSON.stringify({ a: "acct", ids: ["s1", "s2"], day: "2026-08-27" }))
    saved.set(gapKey, alone.gap)

    const [curve, gap] = await Promise.all([
      loadStaffingCurve({ date: DAY, storeId: null, accountId: "acct" }),
      loadScheduleGap({ storeId: null, accountId: "acct", from: DAY }),
    ])
    expect(gap).toEqual(alone.gap)
    expect(curve).toEqual(alone.curve)
    expect(queries()).toBe(2)
    expect(shiftFind.mock.calls[0][0].where.date?.lte).toBeDefined()
  })

  it("a store not on the account reads nothing", async () => {
    expect(await loadStaffingCurve({ date: DAY, storeId: "other", accountId: "acct" })).toBeNull()
    expect(await loadScheduleGap({ storeId: "other", accountId: "acct", from: DAY })).toEqual([])
    expect(queries()).toBe(0)
  })
})
