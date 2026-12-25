/*
 * The Overview's saved reads (`adapters/overview-reads.ts`): guest ratings,
 * the alert inbox and missed punches.
 *
 * For each: a hit equals the miss after a real JSON round trip and runs no
 * read; the key carries the account and the store; a bump of the version its
 * writers move reloads; what must not be saved (a refusal, a null) is not.
 */
import { describe, it, expect, vi, beforeEach } from "vitest"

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
vi.mock("@/app/actions/alerts/inbox-actions", () => ({ getAlertInbox: vi.fn() }))
vi.mock("@/app/actions/ratings/ratings-actions", () => ({ getRatingsSummary: vi.fn() }))
vi.mock("@/lib/counter/labor-leaks", () => ({ loadTimeRecordsNeed: vi.fn() }))
vi.mock("@/lib/counter/adapters/screens", () => ({ loadScreens: vi.fn() }))

import { getAlertInbox } from "@/app/actions/alerts/inbox-actions"
import { getRatingsSummary } from "@/app/actions/ratings/ratings-actions"
import { loadTimeRecordsNeed } from "@/lib/counter/labor-leaks"
import { bumpClosedGeneration, bumpDays, bumpDecisionsGeneration } from "@/lib/cache/closed-range"
import {
  OVERVIEW_SAVED_TTL,
  savedAlertInbox,
  savedRatingsSummary,
  savedTimeRecordsNeed,
  timeRecordsSpan,
} from "@/lib/counter/adapters/overview-reads"

const ACCOUNT = "acct_1"

const RATINGS = {
  windowDays: 30,
  stale: false,
  latestReviewAt: new Date("2026-12-10T19:04:05.123Z"),
  count: 41,
  average: 4.390243902439025,
  lowCount: 3,
  distribution: [1, 2, 3, 10, 25],
  deltaVsPrior: -0.12,
  byPlatform: [
    { platform: "doordash", count: 30, average: 4.3 },
    { platform: "ubereats", count: 11, average: 4.636363636363637 },
  ],
  recent: [
    {
      id: "r1",
      rating: 1,
      reviewText: "Cold fries",
      platform: "doordash",
      reviewedAt: new Date("2026-12-09T03:00:00.000Z"),
      storeName: "Chris N Eddy's Hollywood",
      orderItems: ["Fries"],
    },
  ],
}

const INBOX = {
  ok: true as const,
  data: {
    alerts: [
      {
        id: "a1",
        storeId: "holly",
        storeName: "Hollywood",
        source: "PRICE_DELTA",
        target: "INGREDIENT",
        targetId: "ing_1",
        severity: "CRITICAL",
        status: "OPEN",
        title: "Beef up 18%",
        body: null,
        occurredOn: new Date("2026-12-08T00:00:00.000Z"),
        detectedAt: new Date("2026-12-08T11:22:33.444Z"),
        acknowledgedAt: null,
        explanation: null,
      },
      {
        id: "a2",
        storeId: "holly",
        storeName: "Hollywood",
        source: "ANOMALY_EVENT",
        target: "STORE",
        targetId: null,
        severity: "WATCH",
        status: "OPEN",
        title: "Sales dip",
        body: "Tuesday ran 20% under",
        occurredOn: new Date("2026-12-07T00:00:00.000Z"),
        detectedAt: new Date("2026-12-07T09:00:00.000Z"),
        acknowledgedAt: new Date("2026-12-07T10:00:00.000Z"),
        explanation: "Rain",
      },
    ],
    counts: { open: 2, critical: 1, watch: 1, info: 0, acknowledged: 0, dismissed: 0 },
    bySource: {
      ANOMALY_EVENT: 1,
      PRICE_DELTA: 1,
      HARRI_VARIANCE: 0,
      QUANTITY_SPIKE: 0,
      NEW_PRODUCT: 0,
      STORE_CHECK: 0,
    },
    muteRules: [],
    stores: [{ id: "holly", name: "Hollywood" }],
  },
}

const NEED = { missedIn: 2, missedOut: 1, stores: ["Hollywood"], from: "2026-12-05", to: "2026-12-11" }

beforeEach(() => {
  redisStore.clear()
  ttls.clear()
  redisOn = true
  vi.clearAllMocks()
  vi.mocked(getRatingsSummary).mockImplementation(async () => structuredClone(RATINGS) as never)
  vi.mocked(getAlertInbox).mockImplementation(async () => structuredClone(INBOX) as never)
  vi.mocked(loadTimeRecordsNeed).mockImplementation(async () => structuredClone(NEED) as never)
})

const keysWith = (part: string) => [...redisStore.keys()].filter((k) => k.includes(part))

describe("savedRatingsSummary", () => {
  it("a hit equals the miss after a JSON round trip, and reads nothing", async () => {
    const miss = await savedRatingsSummary({ accountId: ACCOUNT, storeId: null })
    const hit = await savedRatingsSummary({ accountId: ACCOUNT, storeId: null })
    expect(getRatingsSummary).toHaveBeenCalledTimes(1)
    expect(miss).toEqual(RATINGS)
    expect(hit).toEqual(RATINGS)
    expect(hit!.latestReviewAt).toBeInstanceOf(Date)
    expect(hit!.recent[0].reviewedAt).toBeInstanceOf(Date)
    const [key] = keysWith(":ratings:")
    expect(JSON.parse(redisStore.get(key)!).latestReviewAt).toBe("2026-12-10T19:04:05.123Z")
    expect(ttls.get(key)).toBe(OVERVIEW_SAVED_TTL)
  })

  it("keys on account and store, and passes the store through", async () => {
    await savedRatingsSummary({ accountId: ACCOUNT, storeId: "holly" })
    await savedRatingsSummary({ accountId: ACCOUNT, storeId: null })
    await savedRatingsSummary({ accountId: "acct_2", storeId: "holly" })
    expect(getRatingsSummary).toHaveBeenCalledTimes(3)
    expect(vi.mocked(getRatingsSummary).mock.calls[0][0]).toEqual({ storeId: "holly" })
    const keys = keysWith(":ratings:")
    expect(keys.some((k) => k.includes(`:${ACCOUNT}:holly:`))).toBe(true)
    expect(keys.some((k) => k.includes(`:${ACCOUNT}:all:`))).toBe(true)
    expect(keys.some((k) => k.includes(":acct_2:holly:"))).toBe(true)
  })

  it("a generation bump (a ratings sync write) reloads", async () => {
    await savedRatingsSummary({ accountId: ACCOUNT, storeId: null })
    await bumpClosedGeneration()
    await savedRatingsSummary({ accountId: ACCOUNT, storeId: null })
    expect(getRatingsSummary).toHaveBeenCalledTimes(2)
  })

  it("never saves a null (could not answer)", async () => {
    vi.mocked(getRatingsSummary).mockResolvedValue(null)
    expect(await savedRatingsSummary({ accountId: ACCOUNT, storeId: null })).toBeNull()
    expect(await savedRatingsSummary({ accountId: ACCOUNT, storeId: null })).toBeNull()
    expect(getRatingsSummary).toHaveBeenCalledTimes(2)
    expect(keysWith(":ratings:")).toEqual([])
  })

  it("without Redis, reads every time", async () => {
    redisOn = false
    expect(await savedRatingsSummary({ accountId: ACCOUNT, storeId: null })).toEqual(RATINGS)
    await savedRatingsSummary({ accountId: ACCOUNT, storeId: null })
    expect(getRatingsSummary).toHaveBeenCalledTimes(2)
  })
})

describe("savedAlertInbox", () => {
  it("a hit equals the miss after a JSON round trip, and reads nothing", async () => {
    const miss = await savedAlertInbox({ accountId: ACCOUNT, storeId: null })
    const hit = await savedAlertInbox({ accountId: ACCOUNT, storeId: null })
    expect(getAlertInbox).toHaveBeenCalledTimes(1)
    expect(miss).toEqual(INBOX)
    expect(hit).toEqual(INBOX)
    expect(hit.ok && hit.data.alerts[0].occurredOn).toBeInstanceOf(Date)
    expect(hit.ok && hit.data.alerts[1].acknowledgedAt).toBeInstanceOf(Date)
    const [key] = keysWith(":inbox:")
    expect(key).toContain(`account=${ACCOUNT}`)
    expect(key).toContain("store=all")
    expect(key).toMatch(/horizon=\d{4}-\d{2}-\d{2}/)
    expect(ttls.get(key)).toBe(OVERVIEW_SAVED_TTL)
  })

  it("an inbox action (a Decisions bump) reloads, so a dismiss shows on the next look", async () => {
    await savedAlertInbox({ accountId: ACCOUNT, storeId: null })
    await bumpDecisionsGeneration()
    vi.mocked(getAlertInbox).mockResolvedValue({ ...INBOX, data: { ...INBOX.data, alerts: [] } } as never)
    const after = await savedAlertInbox({ accountId: ACCOUNT, storeId: null })
    expect(getAlertInbox).toHaveBeenCalledTimes(2)
    expect(after.ok && after.data.alerts).toEqual([])
  })

  it("a store write (global generation) and today's sync (a day counter) reload too", async () => {
    await savedAlertInbox({ accountId: ACCOUNT, storeId: null })
    await bumpClosedGeneration()
    await savedAlertInbox({ accountId: ACCOUNT, storeId: null })
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles" }).format(new Date())
    await bumpDays([today])
    await savedAlertInbox({ accountId: ACCOUNT, storeId: null })
    expect(getAlertInbox).toHaveBeenCalledTimes(3)
  })

  it("keys on the store asked for", async () => {
    await savedAlertInbox({ accountId: ACCOUNT, storeId: "holly" })
    await savedAlertInbox({ accountId: ACCOUNT, storeId: null })
    expect(getAlertInbox).toHaveBeenCalledTimes(2)
    expect(vi.mocked(getAlertInbox).mock.calls[0][0]).toEqual({ storeId: "holly" })
  })

  it("hands a refusal straight back and never saves it", async () => {
    vi.mocked(getAlertInbox).mockResolvedValue({ ok: false, error: "unauthorized" })
    expect(await savedAlertInbox({ accountId: ACCOUNT, storeId: null })).toEqual({ ok: false, error: "unauthorized" })
    expect(await savedAlertInbox({ accountId: ACCOUNT, storeId: null })).toEqual({ ok: false, error: "unauthorized" })
    expect(getAlertInbox).toHaveBeenCalledTimes(2)
    expect(keysWith(":inbox:")).toEqual([])
  })

  it("a thrown read is not saved and still throws", async () => {
    vi.mocked(getAlertInbox).mockRejectedValueOnce(new Error("db down"))
    await expect(savedAlertInbox({ accountId: ACCOUNT, storeId: null })).rejects.toThrow("db down")
    expect(await savedAlertInbox({ accountId: ACCOUNT, storeId: null })).toEqual(INBOX)
  })
})

describe("savedTimeRecordsNeed", () => {
  const today = new Date("2026-12-11T20:00:00.000Z")

  it("a hit equals the miss, reads nothing, and the key carries account, store and window", async () => {
    const miss = await savedTimeRecordsNeed({ accountId: ACCOUNT, storeId: null, today })
    const hit = await savedTimeRecordsNeed({ accountId: ACCOUNT, storeId: null, today })
    expect(loadTimeRecordsNeed).toHaveBeenCalledTimes(1)
    expect(vi.mocked(loadTimeRecordsNeed).mock.calls[0][0]).toEqual({ accountId: ACCOUNT, storeId: null, today })
    expect(miss).toEqual(NEED)
    expect(hit).toEqual(NEED)
    const [key] = keysWith(":time-records:")
    expect(key).toContain(`account=${ACCOUNT}`)
    expect(key).toContain("store=all")
    expect(key).toContain("from=2026-12-05")
    expect(key).toContain("to=2026-12-11")
  })

  it("covers the same seven days loadTimeRecordsNeed reads", () => {
    const span = timeRecordsSpan(today)
    expect(span.from.toISOString()).toBe("2026-12-05T00:00:00.000Z")
    expect(span.to.toISOString().slice(0, 10)).toBe("2026-12-11")
  })

  it("saves a null answer (no missed punches) too", async () => {
    vi.mocked(loadTimeRecordsNeed).mockResolvedValue(null)
    expect(await savedTimeRecordsNeed({ accountId: ACCOUNT, storeId: null, today })).toBeNull()
    expect(await savedTimeRecordsNeed({ accountId: ACCOUNT, storeId: null, today })).toBeNull()
    expect(loadTimeRecordsNeed).toHaveBeenCalledTimes(1)
  })

  it("a Harri sync's day bump inside the window reloads; one outside does not", async () => {
    await savedTimeRecordsNeed({ accountId: ACCOUNT, storeId: null, today })
    await bumpDays(["2026-11-01"])
    await savedTimeRecordsNeed({ accountId: ACCOUNT, storeId: null, today })
    expect(loadTimeRecordsNeed).toHaveBeenCalledTimes(1)
    await bumpDays(["2026-12-08"])
    await savedTimeRecordsNeed({ accountId: ACCOUNT, storeId: null, today })
    expect(loadTimeRecordsNeed).toHaveBeenCalledTimes(2)
  })

  it("keys on the store", async () => {
    await savedTimeRecordsNeed({ accountId: ACCOUNT, storeId: "holly", today })
    await savedTimeRecordsNeed({ accountId: ACCOUNT, storeId: null, today })
    expect(loadTimeRecordsNeed).toHaveBeenCalledTimes(2)
  })
})

describe("screen warnings", () => {
  const w = (key: string, kind: "off" | "prices", storeId: string, since: string) => ({ key, kind, storeId, screenId: "tv", what: key, why: "", since })
  const today = new Date("2026-12-24T20:00:00Z")

  it("narrows to one store and lets a price change go after 30 days, never a dark TV", async () => {
    const { savedScreenWarnings } = await import("@/lib/counter/adapters/overview-reads")
    const { loadScreens } = await import("@/lib/counter/adapters/screens")
    vi.mocked(loadScreens).mockResolvedValue({
      warnings: [w("off", "off", "gl", "2026-10-01T00:00:00.000Z"), w("new", "prices", "gl", "2026-12-20"), w("old", "prices", "gl", "2026-11-01"), w("other", "prices", "hw", "2026-12-20")],
    } as never)
    const keys = async (storeId: string | null) => (await savedScreenWarnings({ accountId: "acc-screens", storeId, today })).map((x) => x.key)
    expect(await keys("gl")).toEqual(["off", "new"])
    expect(await keys(null)).toEqual(["off", "new", "other"])
  })
})
