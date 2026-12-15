// The staffing curve and the schedule gap, saved under the versions of what
// they read (`staffing-curve.ts`, "Saved in Redis"): the days' version
// (global generation + day counters, moved by the Harri cron and by any
// unscoped HarriShift write) and the Decisions counter (moved by
// `/api/cron/alerts-ingest` after the nightly ML run writes the forecast).
//
// Real `cached` and real version functions over a fake Redis, as in
// `channel-mix-saved.test.ts`. `react`'s `cache` is not mocked, so there is no
// render here and each loader runs its own reads (the in-render sharing is
// `staffing-curve-shared-read.test.ts`).
import { beforeEach, describe, expect, it, vi } from "vitest"

const redisStore = new Map<string, string>()
const ttls = new Map<string, number>()
let redisOn = true
const read = (k: string) => (redisStore.has(k) ? JSON.parse(redisStore.get(k)!) : null)
const incr = (k: string) => {
  const n = Number(read(k) ?? 0) + 1
  redisStore.set(k, JSON.stringify(n))
  return n
}
const fakeRedis = {
  async get(k: string) {
    return read(k)
  },
  async mget(...keys: string[]) {
    return keys.map(read)
  },
  async incr(k: string) {
    return incr(k)
  },
  pipeline() {
    const ops: Array<() => void> = []
    const p = {
      set(k: string, v: unknown, opts?: { ex?: number }) {
        ops.push(() => {
          redisStore.set(k, JSON.stringify(v))
          if (opts?.ex) ttls.set(k, opts.ex)
        })
        return p
      },
      incr(k: string) {
        ops.push(() => incr(k))
        return p
      },
      sadd() {
        return p
      },
      expire() {
        return p
      },
      async exec() {
        ops.forEach((f) => f())
        return []
      },
    }
    return p
  },
}
vi.mock("@/lib/cache/redis", () => ({ getRedis: () => (redisOn ? fakeRedis : null) }))
vi.mock("@/lib/monitoring/cache-stats", () => ({
  bumpHit: () => {},
  bumpMiss: () => {},
  bumpWrite: () => {},
  bumpBust: () => {},
  bumpFailure: () => {},
  prefixOf: (k: string) => k.split(":")[0],
}))
vi.mock("@/lib/monitoring/errors", () => ({ recordError: async () => {} }))

vi.mock("@/lib/account-stores", () => ({
  getScopedStores: async (accountId: string, storeId: string | null) => {
    const all = accountId === "acct" ? [{ id: "s1" }, { id: "s2" }] : accountId === "acct2" ? [{ id: "s9" }] : []
    return storeId === null ? all : all.filter((s) => s.id === storeId)
  },
}))

const d = (ymd: string) => new Date(`${ymd}T00:00:00.000Z`)
const t = (h: number) => new Date(Date.UTC(1970, 0, 1, h))
const ymd = (x: Date) => x.toISOString().slice(0, 10)

const SHIFTS = [
  { storeId: "s1", date: d("2026-08-27"), startTime: t(9), endTime: t(17), isVirtual: false },
  { storeId: "s1", date: d("2026-08-27"), startTime: t(17), endTime: t(1), isVirtual: false },
  { storeId: "s1", date: d("2026-08-27"), startTime: t(18), endTime: t(23), isVirtual: true },
  { storeId: "s2", date: d("2026-08-27"), startTime: t(12), endTime: t(20), isVirtual: false },
  { storeId: "s2", date: d("2026-08-29"), startTime: t(10), endTime: t(14), isVirtual: true },
  { storeId: "s9", date: d("2026-08-27"), startTime: t(0), endTime: t(23), isVirtual: false },
]
const f = (storeId: string, day: string, hourBucket: number, predictedOrders: number, gen: string) => ({
  storeId,
  forecastDate: d(day),
  hourBucket,
  predictedOrders,
  // Not a round number of seconds: survives the JSON round trip as an ISO string.
  generatedAt: new Date(`${gen}T06:00:00.123Z`),
})
const FORECASTS = [
  f("s1", "2026-08-27", 20, 50, "2026-08-25"),
  f("s1", "2026-08-27", 20, 38.4, "2026-08-26"),
  f("s1", "2026-08-27", 21, 36.1, "2026-08-26"),
  f("s1", "2026-08-27", 3, 0, "2026-08-26"),
  f("s2", "2026-08-27", 20, 12.5, "2026-08-26"),
  f("s2", "2026-08-28", 19, 0.1 + 0.2, "2026-08-26"),
  f("s1", "2026-09-02", 18, 30, "2026-08-26"),
  f("s2", "2026-09-02", 18, 11, "2026-08-26"),
  f("s9", "2026-08-27", 20, 1000, "2026-08-26"),
]
const ACCOUNT_OF: Record<string, string> = { s1: "acct", s2: "acct", s9: "acct2" }

type ShiftWhere = { storeId: { in: string[] }; date: { gte: Date; lte?: Date }; isVirtual?: boolean }
const shiftFind = vi.fn(async ({ where, select }: { where: ShiftWhere; select: Record<string, boolean> }) =>
  SHIFTS.filter(
    (s) =>
      where.storeId.in.includes(s.storeId) &&
      s.date >= where.date.gte &&
      (where.date.lte === undefined || s.date <= where.date.lte) &&
      (where.isVirtual === undefined || s.isVirtual === where.isVirtual),
  ).map((s) => Object.fromEntries(Object.keys(select).map((k) => [k, s[k as keyof typeof s]]))),
)
// DISTINCT ON (store, date, hour) ORDER BY generatedAt DESC, written out.
const forecastRaw = vi.fn(async (q: { text: string; values: unknown[] }) => {
  const [account, ...rest] = q.values as string[]
  const day = rest[rest.length - 1]
  const ids = rest.slice(0, -1)
  const onDay = /"forecastDate" = \$\d+::date/.test(q.text)
  const newest = new Map<string, (typeof FORECASTS)[number]>()
  for (const r of FORECASTS) {
    if (ACCOUNT_OF[r.storeId] !== account || !ids.includes(r.storeId)) continue
    if (onDay ? ymd(r.forecastDate) !== day : ymd(r.forecastDate) < day) continue
    const k = `${r.storeId}|${ymd(r.forecastDate)}|${r.hourBucket}`
    const held = newest.get(k)
    if (!held || r.generatedAt > held.generatedAt) newest.set(k, r)
  }
  return [...newest.values()].map((r) => ({ ...r }))
})
vi.mock("@/lib/prisma", () => ({
  prisma: {
    harriShift: { findMany: (a: never) => shiftFind(a) },
    $queryRaw: (q: never) => forecastRaw(q),
  },
}))

import {
  bumpClosedGeneration,
  bumpDays,
  bumpDecisionsGeneration,
  laIsoWeeksSpanning,
} from "@/lib/cache/closed-range"
import { addDaysLA, todayInLA } from "@/lib/dashboard-utils"
import { scheduleSyncWindow } from "@/lib/harri-schedule"
import { SAVED_OPEN_TTL } from "@/lib/counter/adapters/saved-range-read"
import { loadScheduleGap, loadStaffingCurve } from "@/lib/counter/staffing-curve"

const DAY = new Date(2026, 7, 27)
const EMPTY_DAY = new Date(2026, 7, 31)
const queries = () => shiftFind.mock.calls.length + forecastRaw.mock.calls.length
const curve = (storeId: string | null = null, date = DAY, accountId = "acct") =>
  loadStaffingCurve({ date, storeId, accountId })
const gap = (storeId: string | null = null, from = DAY, accountId = "acct") =>
  loadScheduleGap({ storeId, accountId, from })
const savedKeys = (name: string) => [...redisStore.keys()].filter((k) => k.includes(`:labor:${name}:`))

beforeEach(() => {
  redisStore.clear()
  ttls.clear()
  redisOn = true
  shiftFind.mockClear()
  forecastRaw.mockClear()
})

describe("saved curve and gap", () => {
  it("a hit equals the miss after a JSON round trip and runs no query", async () => {
    const missCurve = await curve()
    const missGap = await gap()
    expect(queries()).toBe(4)
    expect(missCurve).not.toBeNull()
    expect(missGap.length).toBeGreaterThan(0)

    shiftFind.mockClear()
    forecastRaw.mockClear()
    const hitCurve = await curve()
    const hitGap = await gap()
    expect(queries()).toBe(0)
    expect(JSON.stringify(hitCurve)).toBe(JSON.stringify(missCurve))
    expect(hitCurve).toEqual(missCurve)
    expect(JSON.stringify(hitGap)).toBe(JSON.stringify(missGap))
    expect(hitGap).toEqual(missGap)
    // What was saved is the result itself, through JSON.
    expect(read(savedKeys("staffcurve")[0])).toEqual({ curve: missCurve })
    expect(read(savedKeys("schedgap")[0])).toEqual(missGap)
  })

  it("the figures are the measured ones: newest generation, virtual slots, other accounts", async () => {
    const c = await curve()
    const at20 = c!.hours.find((h) => h.hour === 20)!
    expect(at20.scheduled).toBe(1)
    expect(at20.demand).toBeCloseTo(50.9)
    expect(await gap()).toEqual([
      { date: "2026-08-28", forecastOrders: 0.1 + 0.2 },
      { date: "2026-09-02", forecastOrders: 41 },
    ])
  })

  it("a day with nothing is null, and the null is saved too", async () => {
    expect(await curve(null, EMPTY_DAY)).toBeNull()
    expect(queries()).toBe(2)
    expect(await curve(null, EMPTY_DAY)).toBeNull()
    expect(queries()).toBe(2)
    expect(read(savedKeys("staffcurve")[0])).toEqual({ curve: null })
  })

  it("the key carries account, store set and day", async () => {
    await curve(null)
    await curve("s1")
    await curve(null, new Date(2026, 7, 28))
    await curve(null, DAY, "acct2")
    await gap(null)
    await gap("s2")
    await gap(null, new Date(2026, 7, 28))
    await gap(null, DAY, "acct2")
    const curves = savedKeys("staffcurve")
    const gaps = savedKeys("schedgap")
    expect(curves).toHaveLength(4)
    expect(gaps).toHaveLength(4)
    for (const ks of [curves, gaps]) {
      expect(ks.some((k) => k.includes("a=acct") && k.includes("ids=[s1,s2]") && k.includes("day=2026-08-27"))).toBe(true)
      expect(ks.some((k) => k.includes("a=acct") && k.includes("day=2026-08-28"))).toBe(true)
      expect(ks.some((k) => k.includes("acct2") && k.includes("ids=[s9]"))).toBe(true)
    }
    expect(curves.some((k) => k.includes("ids=[s1]"))).toBe(true)
    expect(gaps.some((k) => k.includes("ids=[s2]"))).toBe(true)
  })

  it("is kept for ten minutes, a past day included", async () => {
    await curve()
    await gap()
    for (const k of [...savedKeys("staffcurve"), ...savedKeys("schedgap")]) {
      expect(ttls.get(k)).toBe(SAVED_OPEN_TTL)
    }
  })
})

describe("what retires a saved curve or gap", () => {
  async function warm() {
    await curve()
    await gap()
    shiftFind.mockClear()
    forecastRaw.mockClear()
  }
  /** Which of the two reloaded after a bump: [curve, gap]. */
  async function reloaded(): Promise<[boolean, boolean]> {
    await curve()
    const c = queries() > 0
    shiftFind.mockClear()
    forecastRaw.mockClear()
    await gap()
    const g = queries() > 0
    shiftFind.mockClear()
    forecastRaw.mockClear()
    return [c, g]
  }

  it("the nightly forecast (alerts-ingest bumps the Decisions counter): both", async () => {
    await warm()
    await bumpDecisionsGeneration()
    expect(await reloaded()).toEqual([true, true])
  })

  it("an unscoped HarriShift write (Store checks' crew sync: the global generation): both", async () => {
    await warm()
    await bumpClosedGeneration()
    expect(await reloaded()).toEqual([true, true])
  })

  it("the Harri cron writing the curve's day: both", async () => {
    await warm()
    await bumpDays(["2026-08-27"])
    expect(await reloaded()).toEqual([true, true])
  })

  it("the Harri cron writing a later day: the gap, not the curve", async () => {
    await warm()
    await bumpDays(["2026-08-29"])
    expect(await reloaded()).toEqual([false, true])
  })

  it("the gap's version reaches the furthest day the cron can write", async () => {
    await warm()
    await bumpDays([addDaysLA(todayInLA(), 21)])
    expect(await reloaded()).toEqual([false, true])
  })

  it("a day before the curve's: neither", async () => {
    await warm()
    await bumpDays(["2026-08-26"])
    expect(await reloaded()).toEqual([false, false])
  })

  it("without Redis nothing is saved and every look reads", async () => {
    redisOn = false
    const a = await curve()
    const b = await gap()
    expect(queries()).toBe(4)
    expect(await curve()).toEqual(a)
    expect(await gap()).toEqual(b)
    expect(queries()).toBe(8)
  })
})

describe("the gap's span covers every day the Harri cron bumps", () => {
  // The cron's `withScopedWrites` day list (`/api/cron/harri`): the ISO weeks
  // of its labour window (ending today) and of `scheduleSyncWindow()`. Every
  // day in it must fall inside [today, today + 28] or before the gap's day.
  const laDate = (now: Date) =>
    new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles" }).format(now)
  for (const iso of [
    "2026-12-12T08:00:00Z", // midnight LA
    "2026-12-13T07:59:00Z", // 11:59pm LA, already tomorrow in UTC
    "2026-06-14T06:30:00Z", // a Saturday night in summer
    "2026-03-08T10:00:00Z", // the spring clock change
  ]) {
    it(`at ${iso}`, () => {
      const now = new Date(iso)
      const { startDate, endDate } = scheduleSyncWindow(now)
      const days = laIsoWeeksSpanning(startDate.toISOString(), endDate.toISOString())
      const furthest = days[days.length - 1]
      expect(furthest <= addDaysLA(laDate(now), 21)).toBe(true)
    })
  }
})
