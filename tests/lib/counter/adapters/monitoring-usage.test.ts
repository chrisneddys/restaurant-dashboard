import { beforeEach, describe, expect, it, vi } from "vitest"

const db = vi.hoisted(() => ({ $queryRaw: vi.fn(), serviceKey: { findMany: vi.fn() } }))
const redis = vi.hoisted(() => ({ client: null as null | { lrange: ReturnType<typeof vi.fn> } }))
const openTvChannels = vi.hoisted(() => vi.fn())

vi.mock("@/lib/prisma", () => ({ prisma: db }))
vi.mock("@/lib/cache/redis", () => ({ getRedis: () => redis.client }))
vi.mock("@/lib/screens/push", () => ({ openTvChannels }))
vi.mock("@/lib/chat/spend-cap", () => ({ CHAT_DAILY_BUDGET_USD: 25 }))

import { storeDay, usageViews, type UsageData } from "@/lib/counter/adapters/monitoring-usage"
import { usageSnapshot } from "../../../fixtures/usage-snapshot"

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
    expect(usageViews.daysOf(d).days.filter((x) => x.state === "counted")).toEqual([])
    expect(usageViews.daysOf(d).initial).toBeNull()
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
    const days = usageViews.daysOf(d).days.filter((x) => x.state === "counted")
    expect(days.map((x) => [x.n, x.total, x.partial])).toEqual([["27", "50 calls", false], ["28", "400 calls", true]])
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
    const d = data({ keys: [{ id: "k1", service: "microsoft", label: "Sign-in secret", endsAt: new Date("2027-01-12"), note: null }] })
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

describe("Resend's emails without Resend's own figure", () => {
  const notConnected = reading("resend", "read", 0, false, "not connected")
  // Counting began on the 28th; sends from two sources, one refused.
  const sends = [
    { day: "2026-11-28", source: "crew", metric: "out:resend", value: 4 },
    { day: "2026-11-28", source: "dashboard", metric: "out:resend", value: 3 },
    { day: "2026-11-28", source: "crew", metric: "out:resend:refused", value: 1 },
    { day: "2026-11-28", source: "tv", metric: "calls", value: 50 },
  ]
  const meterOf = (d: UsageData, key: string) =>
    usageViews.servicesOf(d).rows.find((r) => r.key === "resend")!.meters.find((m) => m.key === key)

  it("fills both limits from the app's own count, leaving refused calls out", () => {
    const d = data({ readings: [notConnected], days: sends })
    const day = meterOf(d, "resend:sent:day")!
    const month = meterOf(d, "resend:sent:month")!
    expect(day.value).toBe("6 of 100")
    expect(month.value).toBe("6 of 3,000")
    for (const m of [day, month]) {
      expect(m.note).toContain("Counted by the app")
      expect(m.note).toContain("one email")
    }
    expect(month.note).toContain("since 11/28, so not the whole month")
  })

  it("counts the store day for today and the whole month for the month", () => {
    const d = data({
      readings: [notConnected],
      days: [...sends, { day: "2026-11-27", source: "crew", metric: "out:resend", value: 10 }],
    })
    expect(meterOf(d, "resend:sent:day")!.value).toBe("6 of 100")
    expect(meterOf(d, "resend:sent:month")!.value).toBe("16 of 3,000")
  })

  it("lets a real Resend reading win", () => {
    const d = data({
      readings: [reading("resend", "sent", 286), reading("resend", "sentToday", 12), reading("resend", "read", 1)],
      days: sends,
    })
    expect(meterOf(d, "resend:sent:day")!.value).toBe("12 of 100")
    expect(meterOf(d, "resend:sent:month")!.value).toBe("286 of 3,000")
    expect(meterOf(d, "resend:sent:month")!.note).toContain("Resend's own figure")
  })

  it("no longer calls Resend not connected when the app's count is shown, and says whose figure it is", () => {
    const d = data({ readings: [notConnected], days: sends })
    const head = usageViews.headOf(d)
    expect(head.sentence).not.toContain("not connected")
    expect(head.sentence).toContain("app's own count")
    const row = usageViews.servicesOf(d).rows.find((r) => r.key === "resend")!
    expect(row.line).not.toContain("Not connected")
    const fact = row.facts.find((f) => f.k === "Its own total")
    expect(fact?.v).not.toMatch(/^Not connected/)
    expect(fact?.v).toContain("app's own count")
  })

  it("still shows a failed read of a configured key", () => {
    const d = data({ readings: [reading("resend", "read", 0, false, "answered 401")], days: sends })
    const row = usageViews.servicesOf(d).rows.find((r) => r.key === "resend")!
    expect(row.facts.find((f) => f.k === "Its own total")?.v).toMatch(/^Last read failed .*answered 401$/)
    expect(meterOf(d, "resend:sent:day")!.value).toBe("6 of 100")
  })

  it("shows zero on a quiet day once counting has begun, and nothing before it", () => {
    const quiet = data({ readings: [notConnected], days: [{ day: "2026-11-28", source: "tv", metric: "calls", value: 5 }] })
    expect(meterOf(quiet, "resend:sent:day")).toMatchObject({ value: "0 of 100", pct: "0%" })
    const empty = data({ readings: [notConnected] })
    expect(meterOf(empty, "resend:sent:day")).toBeUndefined()
    expect(usageViews.headOf(empty).sentence).toContain("1 service is not connected yet")
    for (const d of [quiet, empty]) {
      const all = [usageViews.headOf(d), usageViews.servicesOf(d), usageViews.summaryOf(d)]
      for (const text of all.flatMap(everyString)) expect(text).not.toMatch(/NaN|Infinity|undefined/)
    }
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
    // 21:00 UTC is 1 pm in Los Angeles.
    expect(usageViews.summaryOf(d).hours[13].total).toBe(40)
  })

  it("still loads when Redis and Pusher fail", async () => {
    redis.client!.lrange.mockRejectedValue(new Error("down"))
    openTvChannels.mockRejectedValue(new Error("down"))
    const d = await usageViews.loadUsage(NOW)
    expect(d.pendingSeen).toBe(false)
    expect(usageViews.liveOf(d).tiles.find((t) => t.key === "tv")!.value).toBe("Pusher did not answer")
    expect(usageViews.headOf(d).fresh).toContain("No service totals read yet")
  })

  it("reads the newest thousand waiting flushes and marks the figure short when that is all it could take", async () => {
    redis.client!.lrange.mockResolvedValue(Array(1000).fill("garbage"))
    const d = await usageViews.loadUsage(NOW)
    expect(redis.client!.lrange).toHaveBeenCalledWith("usage:pending", -1000, -1)
    expect(d.pendingCapped).toBe(true)
    // First, because a long note keeps only its first sentence in view.
    expect(usageViews.headOf(d).fresh).toMatch(/^App counts are short: more than 1,000 flushes are waiting/)
    redis.client!.lrange.mockResolvedValue(["garbage"])
    expect((await usageViews.loadUsage(NOW)).pendingCapped).toBe(false)
  })
})

describe("usage page views over a fuller month", () => {
  it("names database requests for what they are", () => {
    const s = usageViews.summaryOf(usageSnapshot())
    const db = s.resources.find((r) => r.key === "db")!
    expect(db.title).toBe("Database requests")
    expect(db.total).toMatch(/^[\d,]+ requests today$/)
    expect(s.flowNote).toContain("one can run several SQL statements")
  })

  it("gives the flow its six sources, a sentence per picked source, and the gap for other pages", () => {
    const s = usageViews.summaryOf(usageSnapshot())
    expect(s.sources.map((x) => x.key)).toEqual(["tv", "dashboard", "phone", "crew", "sync", "ask"])
    expect(s.sources.find((x) => x.key === "crew")!.calls).toMatch(/^[\d,]+ calls$/)
    expect(s.picked.crew).toMatch(
      /^Today Crew checks uses \d+% of Vercel CPU \(estimated\), \d+% of database requests, \d+% of Redis commands and 40% of server calls\.$/,
    )
    expect(s.picked.tv).toContain("TV screens use ")
    expect(s.flowNote).toContain("Sign-in and other pages, 2% of server calls")
  })

  it("draws all 24 hours by source, later ones not yet reached", () => {
    const s = usageViews.summaryOf(usageSnapshot())
    expect(s.hours).toHaveLength(24)
    expect(s.hours.filter((h) => h.reached)).toHaveLength(15)
    expect(s.hours[14].partial).toBe(true)
    expect(s.hours[15]).toMatchObject({ reached: false, total: 0, ariaLabel: "3 pm: not yet" })
    expect(s.hours[12].segs.map((x) => x.source)).toEqual(["tv", "dashboard", "phone", "crew", "sync", "ask"])
    // "other" is left out of the bars and said in words.
    expect(s.hours[12].total).toBe(s.hours[12].segs.reduce((n, x) => n + x.value, 0))
    expect(s.hours[12].ariaLabel).toMatch(/^12 pm: [\d,]+ calls \(TV screens \d+, /)
    expect(s.hoursNote).toMatch(/Sign-in and other pages, [\d,]+ calls, are left out of the bars\./)
    expect(s.hours.map((h) => h.label).filter(Boolean)).toEqual(["12 am", "6 am", "12 pm", "6 pm", "11 pm"])
  })

  it("lays the month out as a calendar: blanks before the 1st, a shade per day, no count before counting began", () => {
    const d = usageViews.daysOf(usageSnapshot())
    expect(d.lead).toBe(0) // November 1, 2026 is a Sunday
    expect(d.days).toHaveLength(30)
    expect(d.days[0]).toMatchObject({ state: "none", level: 0, total: "No count" })
    expect(d.days[0].ariaLabel).toBe("November 1: no count, counting had not begun")
    expect(d.days[29]).toMatchObject({ state: "future", level: 0, ariaLabel: "November 30: not yet" })
    const counted = d.days.filter((x) => x.state === "counted")
    expect(counted).toHaveLength(26)
    expect(Math.max(...counted.map((x) => x.level))).toBe(4)
    expect(counted.every((x) => x.level >= 1)).toBe(true)
    expect(d.days[27]).toMatchObject({ partial: true, title: "Saturday, November 28" })
    expect(d.days[27].ariaLabel).toMatch(/^November 28, so far: [\d,]+ calls$/)
    expect(d.initial).toBe("2026-11-28")
    expect(d.note).toContain("before counting began on November 3")
    expect(d.days[27].rows[0]).toMatchObject({ source: "crew", sub: "40%" })
  })

  it("lists key end dates soonest first, watching one that ends within 60 days", () => {
    const s = usageViews.servicesOf(usageSnapshot())
    expect(s.keys.map((k) => [k.label, k.when, k.statusWord])).toEqual([
      ["Sign-in secret", "Ends 2027-01-08, in 41 days", "Watch"],
      ["Deploy token", "No end date", "Fine"],
    ])
    expect(s.keys[0]).toMatchObject({ id: "k1", serviceName: "Microsoft 365", endsAt: "2027-01-08", note: "" })
    expect(s.serviceOptions).toHaveLength(15)
  })

  it("puts Vercel's typed figure beside the app's measure, with the gap in words", () => {
    const c = usageViews.servicesOf(usageSnapshot()).cpuCheck
    // 26 days of 10 min each.
    expect(c.app).toBe("4 h 20 min this month")
    expect(c.vercel).toMatch(/^4 h 30 min, typed in Nov 28/)
    expect(c.gap).toBe(
      "By the end of that day the app had measured 4 h 20 min, 4% less than Vercel's figure (10 min short). The app began counting on 11/3, so it reads lower than Vercel until it has counted a whole month.",
    )
  })

  it("asks for Vercel's figure when none is typed, and says when one is from an earlier month", () => {
    const base = usageSnapshot()
    const none = usageViews.servicesOf({ ...base, readings: [] }).cpuCheck
    expect(none.vercel).toBeNull()
    expect(none.gap).toMatch(/^No figure from Vercel's dashboard yet\./)
    const old = usageViews.servicesOf({
      ...base,
      readings: [{ service: "vercel", metric: "cpuDashboard", value: 3600, ok: true, note: null, capturedAt: new Date("2026-10-20T20:00:00Z") }],
    }).cpuCheck
    expect(old.gap).toBe("That figure is from an earlier month. Type this month's to compare.")
  })

  it("has no NaN, undefined or Infinity in any view", () => {
    const d = usageSnapshot()
    const all = [usageViews.headOf(d), usageViews.summaryOf(d), usageViews.sourcesOf(d), usageViews.servicesOf(d), usageViews.liveOf(d), usageViews.daysOf(d)]
    for (const text of all.flatMap(everyString)) expect(text).not.toMatch(/NaN|Infinity|undefined/)
  })
})
