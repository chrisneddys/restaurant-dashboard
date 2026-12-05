import { beforeEach, describe, expect, it, vi } from "vitest"

/**
 * The crew page's refresh answered from Redis (2026-12-05): a phone asking
 * every 15 s must not wake the database unless something on a check was
 * written or a window boundary passed since the last read.
 *
 * November 2026 is PST, so LA = UTC-8. Morning opens 9:00 am, Submit 4:30 pm,
 * due 5:30 pm, 30 min grace.
 */

const redis = vi.hoisted(() => {
  const store = new Map<string, unknown>()
  return {
    store,
    fail: false,
    async get(k: string) {
      if (this.fail) throw new Error("down")
      return store.get(k) ?? null
    },
    async mget(...keys: string[]) {
      if (this.fail) throw new Error("down")
      return keys.map((k) => store.get(k) ?? null)
    },
    async set(k: string, v: unknown) {
      if (this.fail) throw new Error("down")
      store.set(k, v)
      return "OK"
    },
    async incr(k: string) {
      if (this.fail) throw new Error("down")
      const n = Number(store.get(k) ?? 0) + 1
      store.set(k, n)
      return n
    },
  }
})
vi.mock("@/lib/cache/redis", async (orig) => ({
  ...(await orig<typeof import("@/lib/cache/redis")>()),
  getRedis: () => redis,
}))
const db = vi.hoisted(() => ({
  $queryRaw: vi.fn(),
  store: { findMany: vi.fn() },
  checkTemplate: { findMany: vi.fn() },
  checkSubmission: { findMany: vi.fn() },
  checkClosure: { findMany: vi.fn() },
  checkStart: { findMany: vi.fn() },
  checkMark: { findMany: vi.fn() },
  checkPause: { findMany: vi.fn() },
}))
vi.mock("@/lib/prisma", () => ({ prisma: db }))
vi.mock("@/lib/checks/setup", async (orig) => ({ ...(await orig<typeof import("@/lib/checks/setup")>()), ensureCheckSetup: vi.fn(async () => undefined) }))
vi.mock("@/lib/rate-limit", () => ({ rateLimitLocal: vi.fn(() => null), clientIp: () => "1.2.3.4" }))

import { NextRequest } from "next/server"
import { bumpChecksGen, checksGen, MAX_TRUST_MS, stableUntil } from "@/lib/checks/state-gate"
import { GET } from "@/app/api/checks/[code]/state/route"

const MORNING = {
  kind: "MORNING" as const,
  opensAtMin: 540,
  submitFromMin: 990,
  dueAtMin: 1050,
  dueByWeekday: [],
  graceMin: 30, thanksgivingOff: false, thanksgivingOpensMin: null, thanksgivingDueMin: null,
  enabled: true,
}
const row = () => ({ id: "s1", name: "Van Nuys", accountId: "acc1", stage: "ready", templates: [MORNING], db: "hash-a" })
const la = (hhmm: string, day = "2026-11-20") => {
  const [h, m] = hhmm.split(":").map(Number)
  const [y, mo, d] = day.split("-").map(Number)
  return new Date(Date.UTC(y, mo - 1, d, h + 8, m))
}
const get = (q = "") =>
  GET(new NextRequest(`http://x/api/checks/van-nuys-abc123/state${q}`), { params: Promise.resolve({ code: "van-nuys-abc123" }) })

beforeEach(() => {
  vi.clearAllMocks()
  redis.store.clear()
  redis.fail = false
  db.$queryRaw.mockResolvedValue([row()])
  db.store.findMany.mockResolvedValue([{ id: "s1", name: "Van Nuys", lifecycleStage: "ready" }])
  for (const m of ["checkTemplate", "checkSubmission", "checkClosure", "checkStart", "checkMark", "checkPause"] as const) {
    db[m].findMany.mockResolvedValue([])
  }
})

describe("stableUntil", () => {
  it("is the next window boundary when that is within 5 minutes", () => {
    expect(stableUntil([MORNING], la("08:58"))).toEqual(la("09:00"))
    expect(stableUntil([MORNING], la("17:29")).getTime()).toBe(la("17:30").getTime() + 1)
  })
  it("is capped at 5 minutes", () => {
    const now = la("12:00")
    expect(stableUntil([MORNING], now).getTime()).toBe(now.getTime() + MAX_TRUST_MS)
  })
  it("stops at midnight, when the business day rolls over", () => {
    expect(stableUntil([MORNING], la("23:58"))).toEqual(la("00:00", "2026-11-21"))
  })
})

describe("crew refresh through the Redis gate", () => {
  it("answers unchanged without the database once a read has been saved", async () => {
    vi.useFakeTimers({ now: la("12:00") })
    try {
      const first = await (await get()).json()
      const v = first.view.version
      db.$queryRaw.mockClear()
      const res = await get(`?v=${v}`)
      expect(await res.json()).toEqual({ unchanged: true, version: v })
      expect(db.$queryRaw).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it("reads the database again after any check write", async () => {
    vi.useFakeTimers({ now: la("12:00") })
    try {
      const v = (await (await get()).json()).view.version
      await bumpChecksGen()
      db.$queryRaw.mockClear()
      expect(await (await get(`?v=${v}`)).json()).toEqual({ unchanged: true, version: v })
      expect(db.$queryRaw).toHaveBeenCalledTimes(1)
      // That read was saved, so the next ask is Redis only again.
      db.$queryRaw.mockClear()
      await get(`?v=${v}`)
      expect(db.$queryRaw).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it("reads the database again once a window boundary passes", async () => {
    vi.useFakeTimers({ now: la("08:59") })
    try {
      const v = (await (await get()).json()).view.version
      vi.setSystemTime(la("09:00"))
      db.$queryRaw.mockClear()
      const body = await (await get(`?v=${v}`)).json()
      expect(db.$queryRaw).toHaveBeenCalledTimes(1)
      expect(body.view.version).not.toBe(v)
    } finally {
      vi.useRealTimers()
    }
  })

  it("never trusts a different version, and reads the database when Redis fails", async () => {
    vi.useFakeTimers({ now: la("12:00") })
    try {
      await get()
      db.$queryRaw.mockClear()
      await get("?v=someone-else")
      expect(db.$queryRaw).toHaveBeenCalledTimes(1)
      redis.fail = true
      db.$queryRaw.mockClear()
      await get("?v=x")
      expect(db.$queryRaw).toHaveBeenCalledTimes(1)
      expect(await checksGen()).toBeNull()
      await expect(bumpChecksGen()).resolves.toBeUndefined()
    } finally {
      vi.useRealTimers()
    }
  })
})
