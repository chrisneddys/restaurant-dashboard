// @vitest-environment jsdom
/**
 * The owner's count, on the same screens crew count on with a PIN. What is
 * pinned here is the wiring: the walk the page already loaded becomes those
 * screens, a first save opens the count and then saves into it, and a count
 * finished somewhere else is noticed, not quietly restarted.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { CONFIRM_MS } from "@/components/count-flow/confirm"

/** Lets a "tap again to confirm" question stay on screen long enough to be answered. */
const readable = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, CONFIRM_MS + 40))
  })

const at = vi.hoisted(() => ({ query: "" }))
const push = vi.hoisted(() => vi.fn())
vi.mock("@/lib/counter/actions/count", () => ({
  startCount: vi.fn(),
  saveCountItem: vi.fn(),
  finishCount: vi.fn(),
  loadCountView: vi.fn(),
  changeCountItem: vi.fn(),
  setCountWeek: vi.fn(),
}))
vi.mock("@/styles/crew-inventory.css", () => ({}))
vi.mock("@/styles/owner-count.css", () => ({}))
// The screens are fetched once the store is known; here they are there at once.
vi.mock("next/dynamic", async () => {
  const { CrewCount } = await import("@/app/checks/[code]/inventory/crew-count")
  return { default: () => CrewCount }
})
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), replace: vi.fn(), push }),
  useSearchParams: () => new URLSearchParams(at.query),
}))
vi.mock("@/components/counter", () => ({ useSurfaceHref: () => (h: string) => h }))
vi.mock("@/app/dashboard/(counter)/count/store-pick", () => ({ StorePick: () => <div>pick a store</div> }))

import { changeCountItem, finishCount, loadCountView, saveCountItem, startCount } from "@/lib/counter/actions/count"
import type { WalkData, WalkItem } from "@/lib/counter/adapters/count"
import { OwnerCount } from "@/app/dashboard/(counter)/count/owner-count"

const asMock = (fn: unknown) => fn as ReturnType<typeof vi.fn>

const item = (over: Partial<WalkItem> & Pick<WalkItem, "id" | "fullName" | "layers">): WalkItem => ({
  ingredientId: `ing-${over.id}`,
  name: over.fullName,
  area: "frozen",
  areaLabel: "Frozen",
  unit: "each",
  cost: 0.4,
  values: null,
  last: { qty: 144, day: "Sun Nov 30", values: [2, 0] },
  ...over,
})

const rolls = item({
  id: "ci-rolls",
  fullName: "martins bread potato roll sandwich 3.5 inch",
  layers: [
    { label: "Cases", qty: 9, of: "Bags", per: 72, quarters: false },
    { label: "Bags", qty: 8, of: "each", per: 8, quarters: false },
  ],
})
const beef = item({
  id: "ci-beef",
  fullName: "ground beef fine grnd 73/27 creekstone",
  area: "fridge",
  areaLabel: "Refrigeration",
  unit: "lb",
  layers: [
    { label: "Cases", qty: 80.4, of: "lb", per: 80.4, quarters: true },
    { label: "Trays of patties", qty: 19.125, of: "lb", per: 19.125, quarters: true },
  ],
})

const data = (over: Partial<WalkData> = {}): WalkData => ({
  stores: [{ id: "s1", name: "Glendale" }] as WalkData["stores"],
  picked: true,
  storeCards: [],
  store: { id: "s1", name: "Glendale" } as WalkData["store"],
  count: null,
  weekDone: null,
  week: { endDay: "2026-12-20", late: false, switchTo: null },
  lastFinished: null,
  items: [rolls, beef],
  waste: { n: 0, dollars: 0 },
  ...over,
})

const viewWith = (countId: string | null, values: Record<string, number[]>) => ({
  storeName: "Glendale",
  countId,
  items: [
    { id: "ci-rolls", name: "Potato rolls", area: "frozen", areaLabel: "Frozen", photo: null, boxes: [{ label: "Cases", holds: "9 Bags", quarters: false }, { label: "Bags", holds: null, quarters: false }], values: values["ci-rolls"] ?? null },
    { id: "ci-beef", name: "Ground beef", area: "fridge", areaLabel: "Refrigeration", photo: null, boxes: [{ label: "Cases", holds: null, quarters: true }, { label: "Trays of patties", holds: null, quarters: true }], values: values["ci-beef"] ?? null },
  ],
})

const wait = (ms = 0) => act(() => new Promise((r) => setTimeout(r, ms)))
const tap = async (name: string | RegExp) => {
  fireEvent.click(screen.getAllByRole("button", { name })[0])
  await wait()
}
const keys = async (...names: string[]) => {
  for (const n of names) await tap(n)
}
const title = () => screen.getAllByRole("heading", { level: 1 }).at(-1)!.textContent

beforeEach(() => {
  localStorage.clear()
  at.query = ""
  vi.clearAllMocks()
  window.scrollTo = vi.fn() as unknown as typeof window.scrollTo
  asMock(startCount).mockResolvedValue({ ok: true, id: "count1" })
  asMock(saveCountItem).mockResolvedValue({ ok: true })
  asMock(finishCount).mockResolvedValue({ ok: true, id: "count1" })
  asMock(loadCountView).mockResolvedValue({ ok: true, view: viewWith("count1", { "ci-rolls": [2, 3] }) })
})
afterEach(cleanup)

describe("OwnerCount", () => {
  it("opens on the list, with plain names and nothing from last time to copy", async () => {
    render(<OwnerCount data={data()} base="/dashboard/count" />)
    await wait()
    expect(title()).toBe("Inventory")
    expect(screen.getByText("Potato rolls")).toBeTruthy()
    // The walk it was built from carries last time and cost; the screens do not.
    expect(document.body.textContent).not.toMatch(/144|Sun Nov 30|\$/)
  })

  it("opens the inventory on the first save, then saves into it", async () => {
    render(<OwnerCount data={data()} base="/dashboard/count" />)
    await tap(/^Next: Potato rolls/)
    await keys("2", "Next: bags", "1", "Save")
    await waitFor(() => expect(saveCountItem).toHaveBeenCalledTimes(1))
    expect(startCount).toHaveBeenCalledWith("s1", null)
    expect(saveCountItem).toHaveBeenCalledWith({ countId: "count1", countItemId: "ci-rolls", values: [2, 1], was: null, requestId: expect.any(String) })

    // A place done, then on to beef. It is open now, so no second start.
    await tap(/^Next: Fridge/)
    await keys("Next: trays of patties", "1", "Part of one", "Save")
    await waitFor(() => expect(saveCountItem).toHaveBeenCalledTimes(2))
    expect(startCount).toHaveBeenCalledTimes(1)
    expect(asMock(saveCountItem).mock.calls[1][0]).toEqual({ countId: "count1", countItemId: "ci-beef", values: [0, 1.5], was: null, requestId: expect.any(String) })
  })

  it("says far from last time from what the page loaded, without the number", async () => {
    render(<OwnerCount data={data()} base="/dashboard/count" />)
    await tap(/^Next: Potato rolls/)
    await keys("2", "0", "Next: bags", "Save")
    await wait(10)
    expect(document.body.textContent).toContain("A lot more than last time.")
    expect(document.body.textContent).not.toContain("144")
  })

  it("opens a place from the list beside the card, which follows along", async () => {
    render(<OwnerCount data={data({ count: { id: "count9", started: "2026-12-06T10:00:00Z" }, items: [{ ...rolls, values: [3, 2] }, beef] })} base="/dashboard/count" />)
    await wait()
    expect(screen.getByText("Ground beef")).toBeTruthy()
    await tap(/Freezer\s*Done/)
    expect(screen.getByText("3 cases, 2 bags")).toBeTruthy()
  })

  it("has a way back on the phone, where it covers the page", async () => {
    render(<OwnerCount data={data()} base="/m/count" />)
    await tap("Inventory")
    expect(push).toHaveBeenCalledWith("/dashboard/count?store=s1")
  })

  it("says so when it was already sent from somewhere else, and starts no second one", async () => {
    asMock(saveCountItem).mockResolvedValue({ ok: false, error: "This inventory is already finished" })
    asMock(loadCountView).mockResolvedValue({ ok: true, view: viewWith(null, {}) })
    render(<OwnerCount data={data({ count: { id: "count9", started: "2026-12-06T10:00:00Z" } })} base="/dashboard/count" />)
    await tap(/^Next: Potato rolls/)
    await keys("2", "Next: bags", "Save")
    await wait(10)
    await tap("All items")
    expect(document.body.textContent).toMatch(/This inventory was already sent/)
    expect(startCount).not.toHaveBeenCalled()
  })

  it("opens at the last look from Finish it, sends, and points to what comes next", async () => {
    at.query = "finish=1"
    render(<OwnerCount data={data({ count: { id: "count1", started: "2026-12-06T10:00:00Z" }, items: [{ ...rolls, values: [2, 3] }, beef] })} base="/dashboard/count" />)
    await wait()
    expect(title()).toBe("Check before you send")
    await tap("Send it anyway")
    expect(finishCount).not.toHaveBeenCalled()
    await readable()
    await tap("Tap again to send without 1 item")
    await waitFor(() => expect(finishCount).toHaveBeenCalledWith("count1"))
    expect(await screen.findByText("See what to order next")).toBeTruthy()
  })

  it("starts nothing once this week's is in, and changes an item on it with a reason", async () => {
    asMock(changeCountItem).mockResolvedValue({ ok: true, id: "done1" })
    asMock(loadCountView).mockResolvedValue({ ok: true, view: { ...viewWith(null, { "ci-rolls": [2, 1] }), weekDone: { by: "Levon Gambaryan", day: "Sun Dec 6", countId: "done1" } } })
    render(<OwnerCount data={data({ weekDone: { by: "Levon Gambaryan", day: "Sun Dec 6" } })} base="/dashboard/count" />)
    await wait(10)
    expect(screen.queryByRole("button", { name: /^Next:/ })).toBeNull()
    expect(document.body.textContent).toContain("sent Sun Dec 6 by Levon Gambaryan")
    await tap("Change an item")
    await tap(/^Potato rolls/)
    await tap("Found more")
    await keys("2", "Next: bags", "Save the change")
    await waitFor(() => expect(changeCountItem).toHaveBeenCalledWith({ countId: "done1", countItemId: "ci-rolls", values: [4, 1], was: [2, 1], why: "more", requestId: expect.any(String) }))
    expect(startCount).not.toHaveBeenCalled()
    expect(saveCountItem).not.toHaveBeenCalled()
  })

  it("still asks which store when none was picked", () => {
    render(<OwnerCount data={data({ picked: false })} base="/dashboard/count" />)
    expect(screen.getByText("pick a store")).toBeTruthy()
  })
})
