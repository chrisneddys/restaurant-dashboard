import { beforeEach, describe, expect, it, vi } from "vitest"

const db = vi.hoisted(() => ({ $queryRaw: vi.fn(), serviceKey: { findMany: vi.fn() } }))
const redis = vi.hoisted(() => ({ client: null as null | { lrange: ReturnType<typeof vi.fn> } }))
const openTvChannels = vi.hoisted(() => vi.fn())

vi.mock("@/lib/prisma", () => ({ prisma: db }))
vi.mock("@/lib/cache/redis", () => ({ getRedis: () => redis.client }))
vi.mock("@/lib/screens/push", () => ({ openTvChannels }))
vi.mock("@/lib/chat/spend-cap", () => ({ CHAT_DAILY_BUDGET_USD: 25 }))

import { storeDay, usageViews, type UsageData } from "@/lib/counter/adapters/monitoring-usage"

const NOW = new Date("2026-11-28T22:10:00Z") // 2:10 pm in Los Angeles
const READ_AT = new Date("2026-11-28T20:00:00Z")
const reading = (service: string, metric: string, value: number, ok = true, note: string | null = null) => ({
  service, metric, value, ok, note, capturedAt: READ_AT,
})

function data(over: Partial<UsageData> = {}): UsageData {
  return {
    now: NOW, days: [], hours: [], readings: [], keys: [],
    aiToday: 0, aiMonth: 0, connections: 3, tvSockets: 2, pendingSeen: true,
    ...over,
  }
}

const everyString = (value: unknown): string[] =>
  typeof value === "string" ? [value] : value && typeof value === "object" ? Object.values(value).flatMap(everyString) : []

describe("usage page views", () => {
  it("puts a store day on the right date", () => {
    expect(storeDay(new Date("2026-11-28T07:59:00Z"))).toBe("2026-11-27")
    expect(storeDay(new Date("2026-11-28T08:00:00Z"))).toBe("2026-11-28")
  })

  it("says counting has not started on an empty database, with no percentage anywhere", () => {
    const d = data({ aiToday: 0 })
    const head = usageViews.headOf({ ...d, readings: [] })
    expect(head.started).toBe(false)
    // AI spend is always known (zero), so one limit has a figure even on day one.
    expect(head.big.value).toBe("0%")
    const views = [usageViews.summaryOf(d), usageViews.sourcesOf(d), usageViews.daysOf(d), usageViews.liveOf(d)]
    for (const text of views.flatMap(everyString)) {
      expect(text).not.toMatch(/NaN|Infinity|undefined/)
    }
    expect(usageViews.summaryOf(d).started).toBe(false)
    expect(usageViews.summaryOf(d).resources.every((r) => r.rows.length === 0)).toBe(true)
    expect(usageViews.daysOf(d).days).toEqual([])
    expect(usageViews.sourcesOf(d).cards.map((c) => c.calls)).toEqual(Array(6).fill("0"))
  })

  it("names the limit that needs action", () => {
    const head = usageViews.headOf(data({ readings: [reading("upstash", "commands", 460_000), reading("resend", "sent", 300)] }))
    expect(head.status).toEqual({ tone: "bad", word: "Act now" })
    expect(head.sentence).toContain("One limit needs action: Redis commands, this month is at 92%")
    expect(head.big.value).toBe("92%")
    expect(head.big.sub).toBe("460,000 of 500,000")
    expect(head.chips[0]).toEqual({ tone: "bad", text: "1 to act on" })
  })

  it("names the higher of two limits to watch", () => {
    const head = usageViews.headOf(
      data({ readings: [reading("upstash", "commands", 355_000), reading("resend", "sent", 2_250)] }),
    )
    expect(head.status.word).toBe("Watch")
    expect(head.sentence).toContain("2 limits are worth watching: Emails, this month is at 75%")
  })

  it("marks a guessed limit and our own measure in words", () => {
    const d = data({
      readings: [reading("r2", "storedBytes", 891_289_749)],
      days: [{ day: "2026-11-28", source: "all", metric: "cpuMs", value: 600_000 }],
    })
    const meters = usageViews.servicesOf(d).rows.flatMap((r) => r.meters)
    expect(meters.find((m) => m.key === "r2:storedBytes:total")?.note).toContain("Limit to confirm.")
    const cpu = meters.find((m) => m.key === "vercel:cpuSeconds:month")!
    expect(cpu.value).toBe("10 min of 4 h 0 min")
    expect(cpu.note).toContain("Measured by the app")
    expect(cpu.note).toContain("since 11/28, so not the whole month")
  })

  it("splits today by source and marks the CPU split estimated", () => {
    const day = "2026-11-28"
    const d = data({
      days: [
        { day, source: "tv", metric: "calls", value: 300 },
        { day, source: "phone", metric: "calls", value: 100 },
        { day, source: "tv", metric: "wallMs", value: 1_000 },
        { day, source: "phone", metric: "wallMs", value: 3_000 },
        { day, source: "all", metric: "cpuMs", value: 120_000 },
        { day: "2026-11-27", source: "tv", metric: "calls", value: 50 },
      ],
    })
    const summary = usageViews.summaryOf(d)
    const cpu = summary.resources.find((r) => r.key === "cpu")!
    expect(cpu.estimated).toBe(true)
    expect(cpu.total).toBe("2 min today")
    expect(cpu.rows.map((r) => [r.key, r.value, r.sub])).toEqual([["phone", "75%", "about 2 min"], ["tv", "25%", "about 30 s"]])
    const calls = summary.resources.find((r) => r.key === "calls")!
    expect(calls.total).toBe("400 calls today")
    const tv = usageViews.sourcesOf(d).cards.find((c) => c.key === "tv")!
    expect(tv.calls).toBe("300")
    expect(tv.vs).toBe("50 all of yesterday")
    expect(tv.bars[0]).toMatchObject({ title: "Vercel CPU (estimated)", value: "25%" })
    const days = usageViews.daysOf(d).days
    expect(days.map((x) => [x.label, x.total, x.partial])).toEqual([["27", "50 calls", false], ["28", "400 calls", true]])
  })

  it("shows a failed read with its time, and leaves that service out of the ranking", () => {
    const d = data({
      readings: [reading("neon", "read", 0, false, "answered 500"), reading("upstash", "read", 0, false, "not connected")],
    })
    const rows = usageViews.servicesOf(d).rows
    const neon = rows.find((r) => r.key === "neon")!
    expect(neon.meters).toEqual([])
    expect(neon.facts.find((f) => f.k === "Its own total")?.v).toMatch(/^Last read failed Nov 28, 12:00 PM: answered 500$/)
    expect(rows.find((r) => r.key === "upstash")!.line).toBe("Not connected yet")
    expect(usageViews.headOf(d).sentence).toContain("1 service is not connected yet")
  })

  it("believes the newest read: a service that was once not connected and now reads is connected", () => {
    const d = data({
      readings: [reading("neon", "read", 1, true), reading("neon", "computeSeconds", 3600)],
    })
    expect(usageViews.headOf(d).sentence).not.toContain("not connected")
    expect(usageViews.servicesOf(d).rows.find((r) => r.key === "neon")!.facts.find((f) => f.k === "Its own total")).toBeUndefined()
  })

  it("says so when a service's own count is only a floor", () => {
    const d = data({ readings: [reading("resend", "sent", 3500, true, "at least; stopped after 3500")] })
    const m = usageViews.servicesOf(d).rows.find((r) => r.key === "resend")!.meters.find((x) => x.key === "resend:sent:month")!
    expect(m.note).toContain("At least; stopped after 3500.")
  })

  it("watches a key that ends within 60 days", () => {
    const d = data({ keys: [{ service: "microsoft", label: "Sign-in secret", endsAt: new Date("2027-01-12"), note: null }] })
    const ms = usageViews.servicesOf(d).rows.find((r) => r.key === "microsoft")!
    expect(ms.statusWord).toBe("Watch")
    expect(ms.facts.at(-1)).toEqual({ k: "Key · Sign-in secret", v: "ends 2027-01-12" })
  })

  it("lists all fifteen services and shows eight first", () => {
    const services = usageViews.servicesOf(data())
    expect(services.rows).toHaveLength(15)
    expect(services.first).toBe(8)
  })
})

describe("loadUsage", () => {
  beforeEach(() => {
    db.$queryRaw.mockReset().mockResolvedValue([])
    db.serviceKey.findMany.mockReset().mockResolvedValue([])
    openTvChannels.mockReset().mockResolvedValue(4)
    redis.client = { lrange: vi.fn().mockResolvedValue([]) }
  })

  it("makes five queries, one Redis command and one Pusher call for a page view", async () => {
    await usageViews.loadUsage(NOW)
    expect(db.$queryRaw.mock.calls.length + db.serviceKey.findMany.mock.calls.length).toBe(6)
    expect(redis.client!.lrange).toHaveBeenCalledTimes(1)
    expect(openTvChannels).toHaveBeenCalledTimes(1)
  })

  it("adds the counts still waiting in Redis to today", async () => {
    redis.client!.lrange.mockResolvedValue([
      JSON.stringify({ v: 1, instance: "a", rows: [["2026-11-28T21:00:00.000Z", "tv", "calls", 40], ["2026-11-28T21:00:00.000Z", "tv", "dbQueries", 9]] }),
      "garbage",
    ])
    const d = await usageViews.loadUsage(NOW)
    expect(d.pendingSeen).toBe(true)
    expect(usageViews.sourcesOf(d).cards.find((c) => c.key === "tv")!.calls).toBe("40")
    expect(usageViews.summaryOf(d).hours.at(-2)?.value).toBe(40)
  })

  it("still loads when Redis and Pusher fail", async () => {
    redis.client!.lrange.mockRejectedValue(new Error("down"))
    openTvChannels.mockRejectedValue(new Error("down"))
    const d = await usageViews.loadUsage(NOW)
    expect(d.pendingSeen).toBe(false)
    expect(usageViews.liveOf(d).tiles.find((t) => t.key === "tv")!.value).toBe("Pusher did not answer")
    expect(usageViews.headOf(d).fresh).toContain("No service totals read yet")
  })
})
