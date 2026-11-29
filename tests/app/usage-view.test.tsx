// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest"
import { render, screen } from "@testing-library/react"

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => "/dashboard/admin/monitoring/usage",
  useSearchParams: () => new URLSearchParams(),
}))

vi.mock("@/lib/prisma", () => ({ prisma: {} }))
vi.mock("@/lib/cache/redis", () => ({ getRedis: () => null }))
vi.mock("@/lib/screens/push", () => ({ openTvChannels: vi.fn() }))
vi.mock("@/lib/chat/spend-cap", () => ({ CHAT_DAILY_BUDGET_USD: 25 }))

import { ready } from "@/lib/counter/section-data"
import { usageViews, type UsageData } from "@/lib/counter/adapters/monitoring-usage"
import { UsageView } from "@/app/dashboard/(counter)/admin/monitoring/usage/usage-ui"
import { usageTabOf, USAGE_TABS } from "@/lib/counter/usage-tabs"

const day = "2026-11-28"
const full: UsageData = {
  now: new Date("2026-11-28T22:10:00Z"),
  days: [
    { day, source: "tv", metric: "calls", value: 300 },
    { day, source: "tv", metric: "wallMs", value: 1000 },
    { day, source: "tv", metric: "dbQueries", value: 12 },
    { day, source: "all", metric: "cpuMs", value: 120000 },
    { day, source: "sync", metric: "out:otter", value: 40 },
  ],
  hours: [{ hour: new Date("2026-11-28T21:00:00Z"), source: "tv", value: 300 }],
  readings: [{ service: "upstash", metric: "commands", value: 460000, ok: true, note: null, capturedAt: new Date("2026-11-28T20:00:00Z") }],
  keys: [],
  aiToday: 1.5,
  aiMonth: 40,
  connections: 3,
  tvSockets: 2,
  pendingSeen: true,
}
const empty: UsageData = { ...full, days: [], hours: [], readings: [], aiToday: 0, aiMonth: 0 }

const sectionsOf = (d: UsageData) => ({
  head: ready(usageViews.headOf(d)),
  summary: ready(usageViews.summaryOf(d)),
  sources: ready(usageViews.sourcesOf(d)),
  services: ready(usageViews.servicesOf(d)),
  live: ready(usageViews.liveOf(d)),
  days: ready(usageViews.daysOf(d)),
})

describe("UsageView", () => {
  it("falls back to the first tab for an unknown ?tab=", () => {
    expect(usageTabOf("days")).toBe("days")
    expect(usageTabOf("nope")).toBe("summary")
    expect(usageTabOf(undefined)).toBe("summary")
    expect(usageTabOf(["live", "x"])).toBe("live")
  })

  it.each(USAGE_TABS.map((t) => t.key))("draws the %s tab with data and with none", (tab) => {
    for (const d of [full, empty]) {
      const { container, unmount } = render(
        <UsageView sections={sectionsOf(d)} tab={tab} base="/dashboard/admin/monitoring/usage" pending={false} />,
      )
      expect(container.textContent).not.toMatch(/NaN|undefined|\[object/)
      expect(screen.getAllByRole("link", { name: "Days" })[0].getAttribute("href")).toBe(
        "/dashboard/admin/monitoring/usage?tab=days",
      )
      unmount()
    }
  })

  it("answers the question at the top and shows eight services first", () => {
    const { container } = render(
      <UsageView sections={sectionsOf(full)} tab="services" base="/m/monitoring/usage" pending={false} />,
    )
    expect(container.textContent).toContain("One limit needs action")
    expect(container.textContent).toContain("Show all 15")
    expect(container.textContent).toContain("Upstash Redis")
    expect(container.textContent).not.toContain("Shop site")
  })
})
