// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest"
import { act, fireEvent, render, screen, within } from "@testing-library/react"

/** The Checks report's client: every pick is worked out from the payload in hand, and the photo switch saves with a way back. */

const setTaskPhoto = vi.hoisted(() => vi.fn())
vi.mock("@/lib/counter/actions/checks-report", () => ({ setTaskPhoto }))
vi.mock("@/lib/counter/actions/checks", () => ({}))
vi.mock("@/styles/counter-checks-report.css", () => ({}))
vi.mock("@/styles/counter-checks-kit.css", () => ({}))
vi.mock("next/navigation", () => ({
  usePathname: () => "/dashboard/checks/report",
  useSearchParams: () => new URLSearchParams(window.location.search),
  useRouter: () => ({ push: () => { throw new Error("went to the server") }, prefetch: () => {} }),
}))

import { ChecksReportClient } from "@/app/dashboard/(counter)/checks/report/checks-report-client"
import type { ReportCheck, ReportPayload } from "@/lib/checks/report-view"
import { ready } from "@/lib/counter/section-data"

const night = (s: number, d: number, by: number[] | null): ReportCheck => {
  const done = by ? by.filter((x) => x >= 0).length : 0
  return { s, k: 1, d, st: !by ? 3 : done < 2 ? 2 : 0, done, of: 2, l: s, ...(by ? { by, at: by.map((x) => (x < 0 ? -1 : 1110)) } : {}) }
}
const payload: ReportPayload = {
  to: "2026-12-20",
  days: 30,
  stores: [{ id: "hw", name: "Hollywood" }, { id: "gl", name: "Glendale" }],
  people: [{ name: "Ana M.", id: "c-ana" }, { name: "Jose R.", id: "c-jose" }],
  tasks: [
    { s: 0, k: 1, text: "Fryer oil filtered", sec: "Kitchen", id: "i1", photo: false },
    { s: 0, k: 1, text: "Tables wiped", sec: "Front", id: "i2", photo: false },
    { s: 1, k: 1, text: "Fryer oil filtered", sec: "Kitchen", id: "i3", photo: false },
    { s: 1, k: 1, text: "Tables wiped", sec: "Front", id: "i4", photo: false },
  ],
  lists: [[0, 1], [2, 3]],
  checks: Array.from({ length: 30 }, (_, i) => i + 1).slice(0, 29).flatMap((d) => [night(0, d, d === 2 || d === 9 ? [-1, 0] : d === 20 ? null : [0, 1]), night(1, d, [1, 1])]),
  off: [],
  prior: [[0, 40, 90, 100]],
}
const tab = (group: string, name: string) => within(screen.getByRole("group", { name: group })).getByRole("button", { name })

beforeEach(() => {
  window.history.replaceState(null, "", "/dashboard/checks/report")
  setTaskPhoto.mockReset()
  setTaskPhoto.mockResolvedValue({ ok: true })
})
const open = () => render(<ChecksReportClient sections={{ report: ready(payload) }} />)

describe("Checks report", () => {
  it("opens on the task that slips most, and switches range, store and view with no trip to the server", () => {
    open()
    expect(screen.getByText("Fryer oil filtered slips most at Hollywood: 3 of 29 nights.")).toBeTruthy()
    expect(screen.getByText("Missed 3 of 29 nights")).toBeTruthy()
    fireEvent.click(tab("How far back", "7 days"))
    expect(screen.getByText("Fryer oil filtered slips most at Hollywood: 1 of 6 nights.")).toBeTruthy()
    expect(window.location.search).toBe("?range=7")
    fireEvent.click(tab("Store", "Glendale"))
    expect(screen.getByText("Nothing was missed at Glendale.")).toBeTruthy()
    expect(screen.getByText("Every task got done at Glendale in these 7 days.")).toBeTruthy()
    fireEvent.click(tab("View", "Crew"))
    expect(screen.getByRole("link", { name: "Open their page" }).getAttribute("href")).toBe("/dashboard/labor/people/c-jose")
  })

  it("opens a task from the weekday it slips on", () => {
    open()
    fireEvent.click(tab("View", "Weekdays"))
    fireEvent.click(screen.getByRole("button", { name: "Friday night, 2 left undone" }))
    fireEvent.click(within(screen.getByRole("region", { name: "Weekday" })).getAllByRole("button", { name: /Fryer oil filtered/ })[0])
    expect(tab("View", "Tasks").getAttribute("aria-pressed")).toBe("true")
    expect(screen.getByRole("region", { name: "Task" }).textContent).toContain("Fryer oil filtered")
  })

  it("asks for a photo at once, takes it back with Undo, and puts it back when the save fails", async () => {
    open()
    const sw = () => screen.getByRole("switch", { name: /Ask for a photo/ })
    await act(async () => void fireEvent.click(sw()))
    expect(sw().getAttribute("aria-checked")).toBe("true")
    expect(setTaskPhoto).toHaveBeenCalledWith({ storeId: "hw", itemId: "i1", on: true })
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Undo" })))
    expect(setTaskPhoto).toHaveBeenLastCalledWith({ storeId: "hw", itemId: "i1", on: false })
    expect(sw().getAttribute("aria-checked")).toBe("false")
    setTaskPhoto.mockResolvedValueOnce({ ok: false, error: "That task is no longer on the checklist." })
    await act(async () => void fireEvent.click(sw()))
    expect(sw().getAttribute("aria-checked")).toBe("false")
    expect(screen.getByRole("alert").textContent).toContain("no longer on the checklist")
  })
})
