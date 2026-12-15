// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest"
import { render, screen } from "@testing-library/react"

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => "/dashboard/admin/monitoring/usage",
  useSearchParams: () => new URLSearchParams(),
}))

const db = vi.hoisted(() => ({ $queryRaw: vi.fn(), serviceKey: { findMany: vi.fn() } }))
const redis = vi.hoisted(() => ({ client: null as null | { lrange: ReturnType<typeof vi.fn> } }))
const openTvChannels = vi.hoisted(() => vi.fn())
vi.mock("@/lib/prisma", () => ({ prisma: db }))
vi.mock("@/lib/cache/redis", () => ({ getRedis: () => redis.client }))
vi.mock("@/lib/screens/push", () => ({ openTvChannels }))
vi.mock("@/lib/chat/spend-cap", () => ({ CHAT_DAILY_BUDGET_USD: 25 }))
const actions = vi.hoisted(() => ({
  saveServiceKey: vi.fn(async () => ({ ok: true as const })),
  deleteServiceKey: vi.fn(async () => ({ ok: true as const })),
  saveVercelCpuFigure: vi.fn(async () => ({ ok: false as const, error: "Minutes go up to 59" })),
}))
vi.mock("@/lib/counter/actions/usage", () => actions)

import { ready } from "@/lib/counter/section-data"
import type { UsageData } from "@/lib/counter/adapters/monitoring-usage"
import { UsageView } from "@/app/dashboard/(counter)/admin/monitoring/usage/usage-ui"
import { usageTabOf, USAGE_TABS } from "@/lib/counter/usage-tabs"
import { usageSnapshot } from "../fixtures/usage-snapshot"
import { usageViewsOf } from "../fixtures/usage-views"
import { fireEvent, waitFor, within } from "@testing-library/react"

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

/** The page's sections for a snapshot, loaded the way the page loads them. */
const sectionsOf = async (d: UsageData) => {
  const v = await usageViewsOf(d, { db, redis, openTvChannels })
  return {
    head: ready(v.head), summary: ready(v.summary), sources: ready(v.sources),
    services: ready(v.services), live: ready(v.live), days: ready(v.days),
  }
}

describe("UsageView", () => {
  it("falls back to the first tab for an unknown ?tab=", async () => {
    expect(usageTabOf("days")).toBe("days")
    expect(usageTabOf("nope")).toBe("summary")
    expect(usageTabOf(undefined)).toBe("summary")
    expect(usageTabOf(["live", "x"])).toBe("live")
  })

  it.each(USAGE_TABS.map((t) => t.key))("draws the %s tab with data, with a fuller month and with none", async (tab) => {
    for (const d of [full, usageSnapshot(), empty]) {
      const { container, unmount } = render(
        <UsageView sections={await sectionsOf(d)} tab={tab} base="/dashboard/admin/monitoring/usage" pending={false} />,
      )
      expect(container.textContent).not.toMatch(/NaN|undefined|\[object/)
      expect(screen.getAllByRole("link", { name: "Days" })[0].getAttribute("href")).toBe(
        "/dashboard/admin/monitoring/usage?tab=days",
      )
      unmount()
    }
  })

  it("answers the question at the top and shows eight services first", async () => {
    const { container } = render(
      <UsageView sections={await sectionsOf(full)} tab="services" base="/m/monitoring/usage" pending={false} />,
    )
    expect(container.textContent).toContain("One limit needs action")
    expect(container.textContent).toContain("Show all 15")
    expect(container.textContent).toContain("Upstash Redis")
    expect(container.textContent).not.toContain("Shop site")
  })

  it("draws the flow and its stacked form, and a picked source lights only its bands", async () => {
    const { container } = render(
      <UsageView sections={await sectionsOf(usageSnapshot())} tab="summary" base="/dashboard/admin/monitoring/usage" pending={false} />,
    )
    const svg = container.querySelector(".us-flow__svg")!
    expect(svg.getAttribute("role")).toBe("img")
    expect(svg.querySelectorAll(".us-band").length).toBeGreaterThan(12)
    expect(container.querySelectorAll(".us-stacks li")).toHaveLength(4)
    expect(container.textContent).toContain("Database requests")
    fireEvent.click(screen.getByRole("button", { name: "Crew checks" }))
    expect(screen.getByRole("button", { name: "Crew checks" }).getAttribute("aria-pressed")).toBe("true")
    expect(svg.getAttribute("data-picked")).toBe("crew")
    const on = [...svg.querySelectorAll(".us-band[data-on='true']")]
    expect(on.length).toBe(4)
    expect(on.every((b) => b.classList.contains("us-c--crew"))).toBe(true)
    expect(container.textContent).toContain("Today Crew checks uses")
    // Reduced motion is the default until the browser says otherwise: nothing moves, so nothing to pause.
    expect(container.querySelectorAll(".us-dash")).toHaveLength(0)
    expect(screen.queryByRole("button", { name: /live view/ })).toBeNull()
  })

  it("draws 24 hours, the ones still ahead marked, with a key of sources", async () => {
    const { container } = render(
      <UsageView sections={await sectionsOf(usageSnapshot())} tab="summary" base="/dashboard/admin/monitoring/usage" pending={false} />,
    )
    const cols = container.querySelectorAll(".us-hours__col")
    expect(cols).toHaveLength(24)
    expect(container.querySelectorAll(".us-hours__col[data-ahead='true']")).toHaveLength(9)
    expect(screen.getByRole("img", { name: "3 pm: not yet" })).toBeTruthy()
    expect(within(container.querySelector(".us-key")! as HTMLElement).getByText("Scheduled syncs")).toBeTruthy()
  })

  it("shows the month as a calendar and opens a picked day", async () => {
    render(<UsageView sections={await sectionsOf(usageSnapshot())} tab="days" base="/m/monitoring/usage" pending={false} />)
    const grid = screen.getByRole("group", { name: "November, day by day" })
    expect(within(grid).getAllByRole("button")).toHaveLength(30)
    expect((screen.getByRole("button", { name: "November 30: not yet" }) as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getByRole("button", { name: /^November 28, so far/ }).getAttribute("aria-pressed")).toBe("true")
    fireEvent.click(screen.getByRole("button", { name: /^November 10: / }))
    expect(screen.getByRole("button", { name: /^November 10: / }).getAttribute("aria-pressed")).toBe("true")
    expect(screen.getByText(/^Tuesday, November 10 ·/)).toBeTruthy()
  })

  it("lets a developer add a key end date and type Vercel's figure, and shows nothing to edit to anyone else", async () => {
    const { unmount } = render(
      <UsageView sections={await sectionsOf(usageSnapshot())} tab="services" base="/dashboard/admin/monitoring/usage" pending={false} />,
    )
    expect(screen.getByText("Measured by the app")).toBeTruthy()
    expect(screen.queryByRole("button", { name: "Add a key end date" })).toBeNull()
    expect(screen.queryByLabelText("Hours")).toBeNull()
    unmount()

    render(
      <UsageView sections={await sectionsOf(usageSnapshot())} tab="services" base="/dashboard/admin/monitoring/usage" pending={false} canEdit />,
    )
    fireEvent.click(screen.getByRole("button", { name: "Add a key end date" }))
    fireEvent.change(screen.getByLabelText("Service"), { target: { value: "resend" } })
    fireEvent.change(screen.getByLabelText("Which key"), { target: { value: "API key" } })
    fireEvent.change(screen.getByLabelText("Ends on"), { target: { value: "2027-03-01" } })
    fireEvent.click(screen.getByRole("button", { name: "Add it" }))
    await waitFor(() =>
      expect(actions.saveServiceKey).toHaveBeenCalledWith({ id: null, service: "resend", label: "API key", endsAt: "2027-03-01", note: "" }),
    )

    fireEvent.click(screen.getByRole("button", { name: "Change Sign-in secret, Microsoft 365" }))
    expect((screen.getByLabelText("Which key") as HTMLInputElement).value).toBe("Sign-in secret")

    fireEvent.change(screen.getByLabelText("Hours"), { target: { value: "3" } })
    fireEvent.change(screen.getByLabelText("Minutes"), { target: { value: "75" } })
    fireEvent.click(screen.getByRole("button", { name: "Save Vercel’s figure" }))
    await waitFor(() => expect(screen.getByText("Minutes go up to 59")).toBeTruthy())
    expect(actions.saveVercelCpuFigure).toHaveBeenCalledWith({ hours: "3", minutes: "75" })
  })
})
