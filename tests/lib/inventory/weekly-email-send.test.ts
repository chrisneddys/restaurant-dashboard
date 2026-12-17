// The week before, for "▲ $243 more than the week before": one flow read over
// every store's second- and third-newest inventory, no per-store loop.
import { describe, expect, it, vi } from "vitest"

vi.mock("@/lib/prisma", () => ({ prisma: {} }))
vi.mock("@/lib/counter/adapters/inventory-plain", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/counter/adapters/inventory-plain")>()),
  loadFinished: vi.fn(),
}))
vi.mock("@/lib/counter/adapters/count", () => ({ countItems: vi.fn() }))
vi.mock("@/lib/counter/adapters/item-flow", () => ({ loadFlowWeeks: vi.fn() }))

import { loadFinished } from "@/lib/counter/adapters/inventory-plain"
import { countItems } from "@/lib/counter/adapters/count"
import { loadFlowWeeks } from "@/lib/counter/adapters/item-flow"
import { loadWeekBeforeDollars } from "@/lib/inventory/weekly-email-send"

const done = (id: string, storeId: string, at: string, flowAt = at) => ({ id, storeId, at, doneAt: flowAt, flowAt, by: null, minutes: null, late: false })

describe("loadWeekBeforeDollars", () => {
  it("reads the week before every store's latest in one flow read, and tallies its missing dollars", async () => {
    vi.mocked(loadFinished).mockResolvedValue([
      done("h3", "s-h", "2026-12-14T05:00:00Z"),
      done("g2", "s-g", "2026-12-14T04:00:00Z"),
      done("h2", "s-h", "2026-12-07T05:00:00Z"),
      done("g1", "s-g", "2026-12-07T04:00:00Z"),
      done("h1", "s-h", "2026-11-30T05:00:00Z"),
    ])
    vi.mocked(countItems).mockResolvedValue([
      { id: "ci-1", canonicalIngredientId: "ing-1", layers: [], canonicalIngredient: { name: "Potato buns", recipeUnit: "each", costPerRecipeUnit: 0.4, photoBlobPathname: null } },
    ] as never)
    const flow = { start: 100, cameIn: 1000, end: 50, sold: 800, short: 250, shortDollars: 100, rough: false, trim: { state: "none" }, thrownOut: 0, otherLogged: 0, why: { start: "entered", end: "entered", bills: "ok", unreadable: [], recipe: "ok" } }
    vi.mocked(loadFlowWeeks).mockResolvedValue(new Map([["s-h", [new Map([["ing-1", flow]])]]]) as never)

    const out = await loadWeekBeforeDollars("acct-1")

    expect(loadFinished).toHaveBeenCalledWith("acct-1")
    expect(countItems).toHaveBeenCalledWith("acct-1")
    expect(loadFlowWeeks).toHaveBeenCalledTimes(1)
    // Glendale has only two inventories, so no week before; Hollywood's runs from h1 to h2.
    expect(vi.mocked(loadFlowWeeks).mock.calls[0][0]).toEqual({
      accountId: "acct-1",
      asks: [{ storeId: "s-h", marks: [{ countId: "h1", at: new Date("2026-11-30T05:00:00Z") }, { countId: "h2", at: new Date("2026-12-07T05:00:00Z") }] }],
    })
    expect([...out.keys()]).toEqual(["s-h"])
    expect(out.get("s-h")).toMatchObject({ missing: 1, missingALotDollars: 100, allMissingDollars: 100 })
  })

  it("cuts a late inventory's stretch where it was really done (`flowAt`), not at its filing stamp", async () => {
    vi.mocked(loadFlowWeeks).mockClear()
    vi.mocked(loadFinished).mockResolvedValue([
      done("h3", "s-h", "2026-12-14T05:00:00Z"),
      // Filed to the week ending Sun Dec 6 (stamp 3:59 am Mon), really done Mon Dec 7 10:13 am.
      done("h2", "s-h", "2026-12-07T11:59:00Z", "2026-12-07T18:13:00Z"),
      done("h1", "s-h", "2026-11-30T05:00:00Z"),
    ])
    vi.mocked(countItems).mockResolvedValue([])
    vi.mocked(loadFlowWeeks).mockResolvedValue(new Map() as never)
    await loadWeekBeforeDollars("acct-1")
    expect(vi.mocked(loadFlowWeeks).mock.calls[0][0].asks[0].marks[1]).toEqual({ countId: "h2", at: new Date("2026-12-07T18:13:00Z") })
  })

  it("makes no flow read when no store has a week before", async () => {
    vi.mocked(loadFlowWeeks).mockClear()
    vi.mocked(loadFinished).mockResolvedValue([done("g2", "s-g", "2026-12-14T04:00:00Z")])
    vi.mocked(countItems).mockResolvedValue([])
    expect((await loadWeekBeforeDollars("acct-1")).size).toBe(0)
    expect(loadFlowWeeks).not.toHaveBeenCalled()
  })
})
