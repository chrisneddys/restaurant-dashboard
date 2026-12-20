import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"

const stamp = { value: "2026-12-16T19:00:00.000Z" as string | null }
vi.mock("@/lib/chat/data-as-of", () => ({ maxAsOfForTools: vi.fn(async () => stamp.value) }))
const store = new Map<string, unknown>()
const redis = {
  get: vi.fn(async (k: string) => store.get(k) ?? null),
  set: vi.fn(async (k: string, v: unknown) => {
    store.set(k, JSON.parse(JSON.stringify(v)))
    return "OK"
  }),
}
vi.mock("@/lib/cache/redis", () => ({ getRedis: () => redis }))
vi.mock("@/lib/chat/prisma-chat", () => ({ chatPrisma: {} }))
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
let builds = 0
const buildBusinessBrief = vi.fn(async (input: { stamp: string; ctx: { accountId: string } }) => {
  builds++
  await new Promise((r) => setTimeout(r, 5))
  return {
    version: 1,
    accountId: input.ctx.accountId,
    businessDay: "2026-12-16",
    asOf: input.stamp,
    builtAt: new Date().toISOString(),
    stamp: input.stamp,
    text: `brief #${builds}`,
    facts: {},
    pictures: {},
    cards: [],
    unavailable: [],
    buildMs: 5,
  }
})
vi.mock("@/lib/chat/brief/build", () => ({ buildBusinessBrief: (i: never) => buildBusinessBrief(i) }))

import { getBusinessBrief, clearBriefMemory } from "@/lib/chat/brief/cache"

const NOW = new Date("2026-12-16T20:00:00.000Z")

beforeEach(() => {
  clearBriefMemory()
  store.clear()
  builds = 0
  vi.clearAllMocks()
  stamp.value = "2026-12-16T19:00:00.000Z"
  vi.useFakeTimers({ toFake: ["Date"] })
  vi.setSystemTime(NOW)
})
afterEach(() => vi.useRealTimers())

describe("business brief cache", () => {
  it("builds once when nothing is cached, then serves it from memory", async () => {
    const a = await getBusinessBrief("acct-A", { now: NOW })
    expect(a.state).toBe("built")
    const b = await getBusinessBrief("acct-A", { now: NOW })
    expect(b.state).toBe("fresh")
    expect(b.brief.text).toBe("brief #1")
    expect(buildBusinessBrief).toHaveBeenCalledTimes(1)
  })

  it("coalesces concurrent cold builds for one account", async () => {
    const all = await Promise.all([1, 2, 3].map(() => getBusinessBrief("acct-A", { now: NOW })))
    expect(new Set(all.map((r) => r.brief.text))).toEqual(new Set(["brief #1"]))
    expect(buildBusinessBrief).toHaveBeenCalledTimes(1)
  })

  it("keys by account: one account never reads another's brief", async () => {
    await getBusinessBrief("acct-A", { now: NOW })
    const b = await getBusinessBrief("acct-B", { now: NOW })
    expect(b.state).toBe("built")
    expect(b.brief.accountId).toBe("acct-B")
  })

  it("a new sync stamp serves the old brief at once and rebuilds in the background", async () => {
    await getBusinessBrief("acct-A", { now: NOW })
    stamp.value = "2026-12-16T19:30:00.000Z"
    const tasks: Array<() => Promise<unknown>> = []
    const r = await getBusinessBrief("acct-A", { now: NOW, background: (t) => tasks.push(t) })
    expect(r.state).toBe("stale")
    expect(r.brief.text).toBe("brief #1")
    expect(tasks).toHaveLength(1)
    await tasks[0]()
    const after = await getBusinessBrief("acct-A", { now: NOW })
    expect(after.state).toBe("fresh")
    expect(after.brief.text).toBe("brief #2")
  })

  it("a brief from another business day is never served", async () => {
    await getBusinessBrief("acct-A", { now: NOW })
    const tomorrow = new Date("2026-12-17T16:00:00.000Z")
    vi.setSystemTime(tomorrow)
    const r = await getBusinessBrief("acct-A", { now: tomorrow })
    expect(r.state).toBe("built")
  })

  it("another instance picks the brief up from Redis instead of building", async () => {
    await getBusinessBrief("acct-A", { now: NOW })
    clearBriefMemory() // a cold instance: memory empty, Redis warm
    const r = await getBusinessBrief("acct-A", { now: NOW })
    expect(r.state).toBe("fresh")
    expect(buildBusinessBrief).toHaveBeenCalledTimes(1)
    expect(redis.get).toHaveBeenCalledWith("chat-brief:v2:acct-A")
  })
})

describe("after a sync", () => {
  it("reads the stamp past its memo, so the rebuilt brief carries the post-sync stamp", async () => {
    const { refreshBusinessBriefs } = await import("@/lib/chat/brief/cache")
    const { maxAsOfForTools } = await import("@/lib/chat/data-as-of")
    await refreshBusinessBriefs(["acct-A"])
    expect(vi.mocked(maxAsOfForTools).mock.calls[0][1]).toEqual({ fresh: true })
    // A question right after serves it as fresh: no second rebuild.
    const r = await getBusinessBrief("acct-A", { now: NOW })
    expect(r.state).toBe("fresh")
    expect(buildBusinessBrief).toHaveBeenCalledTimes(1)
  })

  it("queues ONE more build behind a build already running, instead of being swallowed by it", async () => {
    const { refreshBusinessBriefs, rebuildBusinessBrief } = await import("@/lib/chat/brief/cache")
    const running = rebuildBusinessBrief("acct-A", { now: NOW }) // started before the sync landed
    stamp.value = "2026-12-16T19:45:00.000Z"
    const a = refreshBusinessBriefs(["acct-A"])
    const b = refreshBusinessBriefs(["acct-A"]) // a second sync in the same window coalesces
    await Promise.all([running, a, b])
    expect(buildBusinessBrief).toHaveBeenCalledTimes(2)
    const r = await getBusinessBrief("acct-A", { now: NOW })
    expect(r.brief.stamp).toBe("2026-12-16T19:45:00.000Z")
    expect(r.state).toBe("fresh")
  })
})
