// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest"
import { render, screen } from "@testing-library/react"

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => "/dashboard/admin/monitoring",
  useSearchParams: () => new URLSearchParams(),
}))
// The views are private to the adapter, so they are read the way the page reads
// them: through `getMonitoringPlainSectionPromises`, over a prisma that answers
// each query with the fixture it asks for.
const db = vi.hoisted(() => ({ data: null as null | Record<string, any> }))
vi.mock("@/lib/prisma", () => {
  const raw = (strings: TemplateStringsArray) => {
    const d = db.data!
    const q = strings.join("?")
    if (q.includes('"JobRun"')) {
      if (q.includes("DISTINCT ON")) return Promise.resolve(d.jobs.lastDone)
      if (q.includes('"lastAt"')) return Promise.resolve(d.jobs.spans)
      return Promise.resolve(d.jobs.days)
    }
    if (q.includes('"ErrorEvent"')) {
      if (q.includes("LIMIT 1000")) return Promise.resolve(d.errors.rows)
      if (d.errors.perDay) return Promise.resolve(d.errors.perDay)
      const per = new Map<string, number>()
      for (const r of d.errors.rows as Array<{ at: Date }>) {
        const day = r.at.toLocaleDateString("en-CA", { timeZone: "America/Los_Angeles" })
        per.set(day, (per.get(day) ?? 0) + 1)
      }
      return Promise.resolve([...per].map(([day, n]) => ({ day, n })))
    }
    if (q.includes('"AiUsageEvent"')) return Promise.resolve(d.ai.rows)
    if (q.includes('"PageView"')) {
      return Promise.resolve(q.includes("LIMIT 3") ? d.people.routes : [{ opens: d.people.opens, people: d.people.people }])
    }
    if (q.includes('"ForecastDailyRevenue"')) return Promise.resolve(d.fc.points)
    throw new Error(`unexpected query: ${q}`)
  }
  return {
    prisma: {
      $queryRaw: raw,
      dbSnapshot: { findFirst: async () => (db.data!.ai.dbBytes === null ? null : { totalBytes: BigInt(db.data!.ai.dbBytes) }) },
      store: { findMany: async () => db.data!.fc.stores },
      jobRun: {
        findFirst: async () => (db.data!.jobs.harriRenewedAt ? { metadata: { renewedAt: db.data!.jobs.harriRenewedAt } } : null),
      },
      mlTrainingRun: {
        findMany: async () =>
          (db.data!.fc.runs as Array<{ error: string | null }>).map((r) => ({ ...r, errorMessage: r.error })),
      },
    },
  }
})

import { awaitSections } from "@/lib/counter/adapters/types"
import {
  getMonitoringPlainSectionPromises,
  jobStates,
  runKind,
  type AiData,
  type ErrorsData,
  type ForecastData,
  type JobsData,
  type PeopleData,
} from "@/lib/counter/adapters/monitoring-plain"
import { causeOf, jobWords, monitoringTabOf, MONITORING_PLAIN_TABS, pageName } from "@/lib/counter/monitoring-words"
import { MonitoringView } from "@/app/dashboard/(counter)/admin/monitoring/monitoring-plain-ui"

// Sat 2026-11-28, 7:15 PM Pacific.
const now = new Date("2026-11-29T03:15:00Z")
const at = (iso: string) => new Date(iso)

const jobs: JobsData = {
  now,
  days: [
    { job: "otter.orders.sync", day: "2026-11-28", runs: 4, bad: 0, partial: 0 },
    { job: "otter.orders.sync", day: "2026-11-27", runs: 5, bad: 0, partial: 0 },
    { job: "db.backup", day: "2026-11-22", runs: 1, bad: 1, partial: 0 },
    { job: "db.backup", day: "2026-11-23", runs: 2, bad: 1, partial: 0 },
    { job: "db.backup", day: "2026-11-28", runs: 1, bad: 0, partial: 0 },
    { job: "harri-labor-sync", day: "2026-11-28", runs: 6, bad: 0, partial: 0 },
  ],
  lastDone: [
    { job: "otter.orders.sync", status: "SUCCESS", startedAt: at("2026-11-29T02:01:00Z"), error: null },
    { job: "db.backup", status: "SUCCESS", startedAt: at("2026-11-28T17:29:00Z"), error: null },
    { job: "harri-labor-sync", status: "SUCCESS", startedAt: at("2026-11-29T01:14:00Z"), error: null },
  ],
  spans: [
    { job: "otter.orders.sync", lastAt: at("2026-11-29T02:01:00Z"), lastOk: at("2026-11-29T02:01:00Z") },
    { job: "db.backup", lastAt: at("2026-11-28T17:29:00Z"), lastOk: at("2026-11-28T17:29:00Z") },
    { job: "harri-labor-sync", lastAt: at("2026-11-29T01:14:00Z"), lastOk: at("2026-11-29T01:14:00Z") },
  ],
}
const broken: JobsData = {
  ...jobs,
  lastDone: jobs.lastDone.map((r) => (r.job === "otter.orders.sync" ? { ...r, status: "FAILURE" } : r)),
}
const errors: ErrorsData = {
  now,
  rows: [
    { source: "render", route: "/dashboard/admin/monitoring/usage", message: "Attempted to call usageTabOf() from the server but usageTabOf is on the client.", at: at("2026-11-29T01:43:00Z") },
    { source: "render", route: "/m", message: "The destination stream errored while writing data.", at: at("2026-11-29T01:43:05Z") },
    { source: "cron.failure-streak", route: null, message: 'Job "db.backup" failed 3 times consecutively', at: at("2026-11-23T21:15:00Z") },
  ],
}
const ai: AiData = {
  now,
  rows: [
    { feature: "invoice-ocr", day: "2026-11-20", usd: 0.78, calls: 205 },
    { feature: "chat", day: "2026-11-25", usd: 0.05, calls: 5 },
    { feature: "embedding", day: "2026-10-10", usd: 0.64, calls: 9 },
  ],
  dbBytes: 533_000_000,
}
const people: PeopleData = { opens: 22, people: 2, routes: [{ route: "/m/count/walk", n: 8 }] }
const fc: ForecastData = {
  now,
  stores: [
    { id: "h", name: "Chris N Eddys - Hollywood" },
    { id: "v", name: "Chris N Eddys - Van Nuys" },
  ],
  runs: [
    { target: "REVENUE", scope: "h", status: "SUCCEEDED", startedAt: at("2026-11-28T17:57:00Z"), error: null },
    { target: "REVENUE", scope: "v", status: "FAILED", startedAt: at("2026-11-28T18:02:00Z"), error: "insufficient_history" },
  ],
  points: [
    { storeId: "h", day: "2026-11-25", pred: 5459, p10: 4710, p90: 6209, actual: 5845 },
    { storeId: "h", day: "2026-11-26", pred: 4092, p10: 3531, p90: 4654, actual: 3909 },
    { storeId: "h", day: "2026-11-28", pred: 6882, p10: 5944, p90: 7821, actual: null },
  ],
}

const empty = {
  jobs: { now, days: [], lastDone: [], spans: [] } as JobsData,
  errors: { now, rows: [] } as ErrorsData,
  ai: { now, rows: [], dbBytes: null } as AiData,
  people: { opens: 0, people: 0, routes: [] } as PeopleData,
  fc: { now, stores: [], runs: [], points: [] } as ForecastData,
}

const full = { jobs, errors, ai, people, fc }
const load = (d: typeof full) => {
  db.data = d
  return awaitSections(getMonitoringPlainSectionPromises({ accountId: "acct", now }))
}
/** The data of each section of one tab-set, the way the page draws them. */
async function views(over: Partial<typeof full> = {}) {
  const s = await load({ ...full, ...over })
  const data = <T,>(x: { status: string; data?: T }): T => {
    expect(x.status).toBe("ready")
    return x.data as T
  }
  return {
    head: data(s.head), summary: data(s.summary), syncs: data(s.syncs),
    problems: data(s.problems), spending: data(s.spending), forecasts: data(s.forecasts),
  }
}

describe("monitoring words", () => {
  it("reads ?tab= and falls back to Summary", () => {
    expect(monitoringTabOf("syncs")).toBe("syncs")
    expect(monitoringTabOf("nope")).toBe("summary")
    expect(monitoringTabOf(undefined)).toBe("summary")
  })
  it("names jobs and pages in words, even ones it has never heard of", () => {
    expect(jobWords("otter.orders.sync").name).toBe("Sales from Otter")
    expect(jobWords("some.new-job").name).toBe("Some new job")
    expect(pageName("/m/count/walk")).toBe("Count walk on the phone")
    expect(pageName("/dashboard/invoices/cm3abcdefghijklmnopqrstu")).toBe("Invoices")
  })
  it("translates errors into what they mean", () => {
    expect(causeOf("cron.failure-streak", 'Job "db.backup" failed 3 times consecutively').title).toBe(
      "Database backup failed 3 times in a row",
    )
    expect(causeOf("cron.staleness", "1 stale job(s): harri-labor-sync (overdue)").title).toBe("Labor from Harri ran late")
    expect(causeOf("render", "x is on the client", "/dashboard/admin/monitoring/usage").title).toBe("The Usage page would not open")
  })
  it("does not call a forecast that kept the current model a failure", () => {
    expect(runKind("FAILED", "seasonal-naive promotion decision — gate_rejected: enriched WAPE fails gate")).toBe("kept")
    expect(runKind("FAILED", "insufficient_history (30 items under 60 days)")).toBe("history")
    expect(runKind("FAILED", "boom")).toBe("failed")
    expect(runKind("FAILED", "insufficient_hourly_history")).toBe("history")
  })
  it("keeps a job error that mentions the network a job error", () => {
    expect(causeOf("cron.otter", "network timeout").title).toBe("An automatic job had a problem")
  })
})

describe("monitoring views", () => {
  it("is red only when the latest try failed", async () => {
    const states = jobStates(jobs)
    const backup = states.find((s) => s.code === "db.backup")!
    expect(backup.tone).toBe("good")
    expect(backup.bad7).toBe(2)
    expect(backup.cells).toEqual(["bad", "mixed", "none", "none", "none", "none", "ok"])
    expect((await views()).head.sentence).toMatch(/^Everything is running\. All 3 automatic jobs/)
    expect((await views()).head.chips[0].text).toBe("2 failed tries this week, all fixed")
    const down = (await views({ jobs: broken })).head
    expect(down.tone).toBe("bad")
    expect(down.sentence).toBe("1 of 3 automatic jobs needs a look: Sales from Otter.")
    expect((await views({ jobs: broken })).summary.needs).toHaveLength(1)
  })
  it("says times in Pacific", async () => {
    const s = (await views()).summary
    expect(s.feeds.find((f) => f.key === "sales")!.line).toBe("Otter · 6:01 PM")
    expect(s.feeds.find((f) => f.key === "backup")!.line).toBe("Saved · 9:29 AM")
    expect(s.feeds.find((f) => f.key === "invoices")!.tone).toBe("bad")
  })
  it("groups problems by cause", async () => {
    const p = (await views()).problems
    expect(p.total).toBe(3)
    expect(p.rows.map((r) => r.title)).toEqual([
      "A page stopped loading partway",
      "The Usage page would not open",
      "Database backup failed 3 times in a row",
    ])
    expect(p.rows[2].word).toBe("Working again")
    expect(p.days.at(-1)!.n).toBe(2)
  })
  it("counts every error, past the 1000 rows kept for grouping", async () => {
    const p = (await views({ errors: { ...errors, perDay: [{ day: "2026-11-28", n: 1500 }, { day: "2026-11-23", n: 2 }] } })).problems
    expect(p.total).toBe(1502)
    expect(p.days.at(-1)!.n).toBe(1500)
  })
  it("shows a day with only part-worked runs as mixed", () => {
    const part: JobsData = { ...jobs, days: [{ job: "db.backup", day: "2026-11-28", runs: 1, bad: 0, partial: 1 }] }
    expect(jobStates(part).find((s) => s.code === "db.backup")!.cells.at(-1)).toBe("mixed")
  })
  it("counts down to the Harri sign-in running out on the Labor feed (#383)", async () => {
    // Renewed Nov 20 → 21 days left on Nov 28 (rounded up): in words, still green.
    const calm = (await views({ jobs: { ...jobs, harriRenewedAt: "2026-11-20T03:00:00Z" } })).summary
    const labor = calm.feeds.find((f) => f.key === "labor")!
    expect(labor.line).toMatch(/· sign-in: 21 days left$/)
    expect(labor.tone).toBe("good")
    expect(calm.needs.some((n) => n.key === "harri-signin")).toBe(false)
    // Renewed Nov 5 → day 24, 6 days left: amber, and a line under Needs you.
    const soon = (await views({ jobs: { ...jobs, harriRenewedAt: "2026-11-05T03:00:00Z" } })).summary
    const late = soon.feeds.find((f) => f.key === "labor")!
    expect(late.line).toMatch(/sign-in: 6 days left$/)
    expect(late.tone).toBe("warn")
    expect(late.word).toBe("Sign-in ends soon")
    expect(soon.needs.find((n) => n.key === "harri-signin")!.what).toBe("Renew the Harri sign-in: 6 days left")
  })
  it("adds up AI cost over 30 days and the 30 before", async () => {
    const s = (await views()).spending
    expect(s.last30).toBeCloseTo(0.83)
    expect(s.prev30).toBeCloseTo(0.64)
    expect(s.parts[0].label).toBe("Reading invoices")
    expect(s.sentence).toMatch(/almost all of it/)
    expect(s.db).toBe("533.0 MB")
  })
  it("checks forecasts against sales and says which stores wait on history", async () => {
    const f = (await views()).forecasts
    expect(f.accuracy).toMatchObject({ store: "Hollywood", inside: 2, of: 2 })
    expect(f.rows.find((r) => r.stores === "Van Nuys")!.word).toBe("Waiting on history")
    expect(f.chart!.points).toHaveLength(15)
  })
})

describe("MonitoringView", () => {
  it.each(MONITORING_PLAIN_TABS.map((t) => t.key))("draws the %s tab with data and with none", async (tab) => {
    for (const s of [await load(full), await load(empty)]) {
      const { container, unmount } = render(
        <MonitoringView
          sections={s}
          tab={tab}
          base="/dashboard/admin/monitoring"
          usageHref="/dashboard/admin/monitoring/usage"
          details={[{ label: "Usage", href: "/dashboard/admin/monitoring/usage" }]}
          pending={false}
        />,
      )
      expect(container.textContent).not.toMatch(/NaN|undefined|\[object|Infinity/)
      expect(screen.getAllByRole("link", { name: "Problems" })[0].getAttribute("href")).toBe(
        "/dashboard/admin/monitoring?tab=problems",
      )
      unmount()
    }
  })
})

describe("DataFlow drawing (#397)", () => {
  it("keeps a stopped source's status short enough for its box", async () => {
    const { DataFlow } = await import("@/app/dashboard/(counter)/admin/monitoring/monitoring-visuals")
    const feeds = [
      { key: "sales", label: "Sales", line: "Otter · has not run in 30 days", icon: "sales", tone: "bad", word: "Not running" },
      { key: "labor", label: "Labor", line: "Harri · 2 hours ago · sign-in: 12 days left", icon: "labor", tone: "good", word: "Fresh" },
      { key: "invoices", label: "Invoices", line: "Email · 1 hour ago", icon: "invoices", tone: "good", word: "Fresh" },
    ] as unknown as Parameters<typeof DataFlow>[0]["feeds"]
    const { container } = render(<DataFlow feeds={feeds} />)
    const subs = [...container.querySelectorAll(".mo-flow__wide text.mo-flow__sub")].map((t) => t.textContent)
    expect(subs).toContain("Sales · Not running")
    expect(subs).toContain("Labor · 2 hours ago")
    expect(subs.join(" ")).not.toContain("30 days")
  })
})
