// loadLaborCrew: the People and Time clock tabs' rows. These tests run the
// loader against an in-memory Prisma that honours the `where` clauses it is
// given, so the figures below are what the queries select, not what a mock
// was told to return. The expected values were checked against the loader as
// it was before it was flattened and saved in Redis (three sequential round
// trips, no cache): same output, row for row.

import { describe, it, expect, vi, beforeEach } from "vitest"

/* ── A tiny Prisma that filters ─────────────────────────────────────── */

type Row = Record<string, unknown>

const T = (iso: string) => new Date(`${iso}T00:00:00Z`)

function matches(row: Row, where: Record<string, unknown> | undefined): boolean {
  if (!where) return true
  return Object.entries(where).every(([k, cond]) => {
    const v = row[k]
    if (cond !== null && typeof cond === "object" && !(cond instanceof Date)) {
      const c = cond as { in?: unknown[]; gte?: Date; lte?: Date; not?: unknown }
      const key = (x: unknown) => (x instanceof Date ? x.getTime() : x)
      if (c.in && !c.in.map(key).includes(key(v))) return false
      if (c.gte && !((v as Date).getTime() >= c.gte.getTime())) return false
      if (c.lte && !((v as Date).getTime() <= c.lte.getTime())) return false
      if ("not" in c && v === c.not) return false
      return true
    }
    return v === cond
  })
}

const pick = (row: Row, select: Record<string, boolean>) =>
  Object.fromEntries(Object.keys(select).filter((k) => select[k]).map((k) => [k, row[k]]))

const db: { store: Row[]; shift: Row[]; alert: Row[]; employee: Row[] } = {
  store: [],
  shift: [],
  alert: [],
  employee: [],
}

/** Every query, in call order, with how many queries had resolved when it was issued. */
const calls: Array<{ q: string; resolvedBefore: number }> = []
let resolved = 0
const query = <R,>(q: string, run: () => R): Promise<R> => {
  calls.push({ q, resolvedBefore: resolved })
  return new Promise((res) =>
    setTimeout(() => {
      resolved += 1
      res(run())
    }, 0),
  )
}

vi.mock("@/lib/prisma", () => ({
  prisma: {
    store: {
      findMany: vi.fn((a: { where: Row }) =>
        query("store.findMany", () =>
          db.store.filter((s) => matches(s, a.where)).sort((x, y) => String(x.name).localeCompare(String(y.name))),
        ),
      ),
    },
    harriShift: {
      findMany: vi.fn((a: { where: Row; select: Record<string, boolean> }) =>
        query("harriShift.findMany", () => db.shift.filter((r) => matches(r, a.where)).map((r) => pick(r, a.select))),
      ),
      groupBy: vi.fn((a: { by: string[]; where: Row }) =>
        query("harriShift.groupBy", () => {
          const groups = new Map<string, { userId: unknown; weekStart: Date; _sum: { minutes: number } }>()
          for (const r of db.shift.filter((r) => matches(r, a.where))) {
            const k = `${r.userId}|${(r.weekStart as Date).getTime()}`
            const g = groups.get(k) ?? { userId: r.userId, weekStart: r.weekStart as Date, _sum: { minutes: 0 } }
            g._sum.minutes += r.minutes as number
            groups.set(k, g)
          }
          return [...groups.values()]
        }),
      ),
    },
    harriTimekeepingAlert: {
      findMany: vi.fn((a: { where: Row; select: Record<string, boolean> }) =>
        query("harriTimekeepingAlert.findMany", () =>
          db.alert.filter((r) => matches(r, a.where)).map((r) => pick(r, a.select)),
        ),
      ),
    },
    harriEmployee: {
      findMany: vi.fn((a: { where: Row; select: Record<string, boolean> }) =>
        query("harriEmployee.findMany", () =>
          db.employee.filter((r) => matches(r, a.where)).map((r) => pick(r, a.select)),
        ),
      ),
    },
  },
}))

// Redis, as far as it matters here: a value goes in and out as JSON.
const redis = new Map<string, string>()
const cachedCalls: Array<{ key: string; ttl: number; tags: string[] }> = []
vi.mock("@/lib/cache/cached", async (orig) => ({
  ...(await orig<typeof import("@/lib/cache/cached")>()),
  cached: vi.fn(async (key: string, ttl: number, tags: string[], loader: () => Promise<unknown>) => {
    cachedCalls.push({ key, ttl, tags })
    const hit = redis.get(key)
    if (hit !== undefined) return JSON.parse(hit)
    const value = await loader()
    if (value !== null && value !== undefined) redis.set(key, JSON.stringify(value))
    return value
  }),
}))

import { loadLaborCrew } from "@/lib/counter/labor-crew-load"
import { loadLeakLedger } from "@/lib/counter/labor-leaks"

/* ── The fixture ────────────────────────────────────────────────────── */

// Range Wed 2026-11-04 .. Fri 2026-11-06; its shifts were published under the
// week of Mon 2026-11-02.
const RANGE = { start: new Date(2026, 10, 4), end: new Date(2026, 10, 6) }
const EMPTY_RANGE = { start: new Date(2026, 0, 5), end: new Date(2026, 0, 6) }
const WEEK = T("2026-11-02")
const PREV_WEEK = T("2026-10-26")

const shift = (id: string, storeId: string, userId: number | null, date: string, minutes: number, weekStart = WEEK, isVirtual = false) => ({
  id,
  storeId,
  userId,
  date: T(date),
  weekStart,
  minutes,
  isVirtual,
})

function seed() {
  db.store = [
    { id: "s-holly", accountId: "acct-a", name: "Chris N Eddy's - Hollywood", isActive: true },
    { id: "s-vn", accountId: "acct-a", name: "Chris N Eddy's - Van Nuys", isActive: true },
    { id: "s-closed", accountId: "acct-a", name: "Chris N Eddy's - Closed", isActive: false },
    { id: "s-other", accountId: "acct-b", name: "Someone Else", isActive: true },
  ]
  db.shift = [
    // Person 101 works at both of this account's stores inside the range...
    shift("a", "s-holly", 101, "2026-11-04", 480),
    shift("b", "s-vn", 101, "2026-11-05", 420),
    // ...and again later the same week, outside the range: counts in `weeks` only.
    shift("c", "s-vn", 101, "2026-11-08", 600),
    // ...and at another account's store the same week: never counted.
    shift("d", "s-other", 101, "2026-11-04", 999),
    // ...and at an inactive store on this account: not a store this page reads.
    shift("e", "s-closed", 101, "2026-11-04", 300),
    // Person 102, one store; a shift of theirs from the previous week is not read.
    shift("f", "s-holly", 102, "2026-11-06", 360),
    shift("g", "s-holly", 102, "2026-10-30", 240, PREV_WEEK),
    // An unfilled slot: nobody's hours.
    shift("h", "s-holly", null, "2026-11-05", 500, WEEK, true),
    // Person 105 is only ever at the other account.
    shift("i", "s-other", 105, "2026-11-05", 480),
  ]
  db.alert = [
    { storeId: "s-holly", userId: 101, date: T("2026-11-04"), alertCode: "LATE_CLOCK_OUT", timeDiffSec: 900 },
    { storeId: "s-vn", userId: 101, date: T("2026-11-05"), alertCode: "MISSED_CLOCK_IN", timeDiffSec: null },
    // Person 103 is flagged but has no shift in the range.
    { storeId: "s-holly", userId: 103, date: T("2026-11-05"), alertCode: "EARLY_CLOCK_IN", timeDiffSec: -600 },
    // Out of range, and another account's store.
    { storeId: "s-holly", userId: 102, date: T("2026-11-07"), alertCode: "LATE_CLOCK_IN", timeDiffSec: 120 },
    { storeId: "s-other", userId: 105, date: T("2026-11-05"), alertCode: "LATE_CLOCK_OUT", timeDiffSec: 300 },
  ]
  db.employee = [
    { storeId: "s-holly", userId: 101, firstName: "Ana", lastName: "Gomez" },
    { storeId: "s-vn", userId: 101, firstName: "Ana", lastName: "Gomez" },
    { storeId: "s-holly", userId: 102, firstName: "Ben", lastName: null },
    { storeId: "s-holly", userId: 103, firstName: "Cruz", lastName: "Diaz" },
    // In the directory but not in the range.
    { storeId: "s-holly", userId: 104, firstName: "Dee", lastName: "Ell" },
    // Same person id, another account's store.
    { storeId: "s-other", userId: 102, firstName: "Not", lastName: "Ours" },
  ]
}

beforeEach(() => {
  vi.clearAllMocks()
  redis.clear()
  cachedCalls.length = 0
  calls.length = 0
  resolved = 0
  seed()
})

const ALL_STORES_EXPECTED = {
  stores: [
    { id: "s-holly", name: "Hollywood" },
    { id: "s-vn", name: "Van Nuys" },
  ],
  shifts: [
    { storeId: "s-holly", userId: 101, minutes: 480, weekStart: "2026-11-02" },
    { storeId: "s-vn", userId: 101, minutes: 420, weekStart: "2026-11-02" },
    { storeId: "s-holly", userId: 102, minutes: 360, weekStart: "2026-11-02" },
  ],
  weeks: [
    { userId: 101, weekStart: "2026-11-02", minutes: 1500 },
    { userId: 102, weekStart: "2026-11-02", minutes: 360 },
  ],
  alerts: [
    { storeId: "s-holly", userId: 101, alertCode: "LATE_CLOCK_OUT" },
    { storeId: "s-vn", userId: 101, alertCode: "MISSED_CLOCK_IN" },
    { storeId: "s-holly", userId: 103, alertCode: "EARLY_CLOCK_IN" },
  ],
  names: [
    { userId: 101, firstName: "Ana", lastName: "Gomez" },
    { userId: 101, firstName: "Ana", lastName: "Gomez" },
    { userId: 102, firstName: "Ben", lastName: null },
    { userId: 103, firstName: "Cruz", lastName: "Diaz" },
  ],
}

describe("loadLaborCrew", () => {
  it("reads every store on the account: a person at two stores, a flagged person with no shift", async () => {
    const crew = await loadLaborCrew({ range: RANGE, storeId: null, accountId: "acct-a" })
    expect(crew).toEqual(ALL_STORES_EXPECTED)
  })

  it("on one store, still sums the person's whole week across the account's stores", async () => {
    const crew = await loadLaborCrew({ range: RANGE, storeId: "s-holly", accountId: "acct-a" })
    expect(crew).toEqual({
      stores: [{ id: "s-holly", name: "Hollywood" }],
      shifts: [
        { storeId: "s-holly", userId: 101, minutes: 480, weekStart: "2026-11-02" },
        { storeId: "s-holly", userId: 102, minutes: 360, weekStart: "2026-11-02" },
      ],
      weeks: [
        { userId: 101, weekStart: "2026-11-02", minutes: 1500 },
        { userId: 102, weekStart: "2026-11-02", minutes: 360 },
      ],
      alerts: [
        { storeId: "s-holly", userId: 101, alertCode: "LATE_CLOCK_OUT" },
        { storeId: "s-holly", userId: 103, alertCode: "EARLY_CLOCK_IN" },
      ],
      names: [
        { userId: 101, firstName: "Ana", lastName: "Gomez" },
        { userId: 102, firstName: "Ben", lastName: null },
        { userId: 103, firstName: "Cruz", lastName: "Diaz" },
      ],
    })
  })

  it("an empty range is empty, and asks for no weeks and no names", async () => {
    const crew = await loadLaborCrew({ range: EMPTY_RANGE, storeId: null, accountId: "acct-a" })
    expect(crew).toEqual({ stores: ALL_STORES_EXPECTED.stores, shifts: [], weeks: [], alerts: [], names: [] })
    expect(calls.map((c) => c.q)).not.toContain("harriShift.groupBy")
    expect(calls.map((c) => c.q)).not.toContain("harriEmployee.findMany")
  })

  it("a store that is not on the account reads nothing", async () => {
    const crew = await loadLaborCrew({ range: RANGE, storeId: "s-other", accountId: "acct-a" })
    expect(crew).toEqual({ stores: [], shifts: [], weeks: [], alerts: [], names: [] })
    expect(calls.every((c) => c.q === "store.findMany")).toBe(true)
  })

  it("the week totals and the names are read together, after the shifts and alerts (two round trips, not three)", async () => {
    await loadLaborCrew({ range: RANGE, storeId: null, accountId: "acct-a" })
    const at = (q: string) => calls.find((c) => c.q === q)!.resolvedBefore
    // The store list (request-memoised in a render; not here) is read before anything else.
    const storeReads = calls.filter((c) => c.q === "store.findMany")
    expect(storeReads.every((c) => c.resolvedBefore === 0)).toBe(true)
    // Then shifts + alerts together...
    const first = at("harriShift.findMany")
    expect(first).toBe(storeReads.length)
    expect(at("harriTimekeepingAlert.findMany")).toBe(first)
    // ...then the week totals and the names together, once both have landed.
    expect(at("harriShift.groupBy")).toBe(first + 2)
    expect(at("harriEmployee.findMany")).toBe(first + 2)
    expect(calls.filter((c) => c.q !== "store.findMany")).toHaveLength(4)
  })

  it("is saved under the account, the sorted stores and the range, tagged harri, and comes back identical from JSON", async () => {
    const first = await loadLaborCrew({ range: RANGE, storeId: null, accountId: "acct-a" })
    expect(cachedCalls).toHaveLength(1)
    const { key, tags } = cachedCalls[0]
    expect(key).toMatch(/^counter:laborcrew2:/)
    expect(key).toContain("a=acct-a")
    expect(key).toContain("ids=[s-holly,s-vn]")
    expect(key).toContain("from=2026-11-04T00:00:00.000Z")
    expect(key).toContain("to=2026-11-06T23:59:59.000Z")
    expect(tags).toContain("harri")

    // The saved payload is JSON-safe as it stands: nothing in it changes on the way through.
    const saved = redis.get(key)!
    expect(JSON.parse(saved)).toEqual(JSON.parse(JSON.stringify(JSON.parse(saved))))
    // Crew names are never saved: only shifts, weeks and alerts.
    expect(Object.keys(JSON.parse(saved)).sort()).toEqual(["alerts", "shifts", "weeks"])
    expect(saved).not.toMatch(/firstName|lastName|Ana|Gomez|Cruz|Diaz|Ben/)

    const queriesBefore = calls.length
    const second = await loadLaborCrew({ range: RANGE, storeId: null, accountId: "acct-a" })
    expect(second).toEqual(first)
    expect(second).toEqual(ALL_STORES_EXPECTED)
    // A hit runs exactly one data query, the names (the store list is
    // request-memoised in a render; not in this test).
    expect(calls.slice(queriesBefore).filter((c) => c.q !== "store.findMany").map((c) => c.q)).toEqual([
      "harriEmployee.findMany",
    ])
  })

  it("a hit reads names fresh: a renamed crew member shows the new name", async () => {
    await loadLaborCrew({ range: RANGE, storeId: null, accountId: "acct-a" })
    db.employee[3].firstName = "Cruzita"
    const again = await loadLaborCrew({ range: RANGE, storeId: null, accountId: "acct-a" })
    expect(again.names).toContainEqual({ userId: 103, firstName: "Cruzita", lastName: "Diaz" })
  })

  it("does not put store names in the saved copy: a renamed store shows its new name at once", async () => {
    await loadLaborCrew({ range: RANGE, storeId: null, accountId: "acct-a" })
    db.store[0].name = "Chris N Eddy's - Sunset"
    const again = await loadLaborCrew({ range: RANGE, storeId: null, accountId: "acct-a" })
    expect(again.stores[0]).toEqual({ id: "s-holly", name: "Sunset" })
  })
})

describe("loadLeakLedger, on the same alert read", () => {
  it("builds the same ledger, and saves only the three columns it uses", async () => {
    const ledger = await loadLeakLedger({ range: RANGE, storeId: null, accountId: "acct-a", blendedRate: 20 })
    expect(ledger.leakedHours).toBeCloseTo(900 / 3600 + 600 / 3600)
    expect(ledger.leakedCost).toBeCloseTo((1500 / 3600) * 20)
    expect(ledger.uncostableAlerts).toBe(1)
    expect(ledger.rows.map((r) => [r.code, r.alerts, r.people])).toEqual([
      ["LATE_CLOCK_OUT", 1, 1],
      ["MISSED_CLOCK_IN", 1, 1],
      ["EARLY_CLOCK_IN", 1, 1],
    ])

    const leakKey = cachedCalls.find((c) => c.key.startsWith("counter:leaks:"))!.key
    const saved = JSON.parse(redis.get(leakKey)!) as Row[]
    expect(saved).toEqual([
      { alertCode: "LATE_CLOCK_OUT", timeDiffSec: 900, userId: 101 },
      { alertCode: "MISSED_CLOCK_IN", timeDiffSec: null, userId: 101 },
      { alertCode: "EARLY_CLOCK_IN", timeDiffSec: -600, userId: 103 },
    ])
    for (const r of saved) expect(Object.keys(r).sort()).toEqual(["alertCode", "timeDiffSec", "userId"])

    // From the saved copy, with another rate: same rows, rate applied outside the cache.
    const again = await loadLeakLedger({ range: RANGE, storeId: null, accountId: "acct-a", blendedRate: 30 })
    expect(again.leakedHours).toBeCloseTo(ledger.leakedHours)
    expect(again.leakedCost).toBeCloseTo((1500 / 3600) * 30)
  })
})
