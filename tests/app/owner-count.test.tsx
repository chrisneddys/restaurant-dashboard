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

vi.mock("@/lib/counter/actions/count", () => ({
  startCount: vi.fn(),
  saveCountItem: vi.fn(),
  finishCount: vi.fn(),
  loadCountView: vi.fn(),
  changeCountItem: vi.fn(),
}))
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), replace: vi.fn(), push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}))
vi.mock("@/components/counter", () => ({ useSurfaceHref: () => (h: string) => h }))
vi.mock("@/app/dashboard/(counter)/count/count-walk", () => ({ CountWalk: () => <div>pick a store</div> }))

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
  last: { qty: 144, day: "Sun 30 Nov", values: [2, 0] },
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

beforeEach(() => {
  vi.clearAllMocks()
  window.scrollTo = vi.fn() as unknown as typeof window.scrollTo
  asMock(startCount).mockResolvedValue({ ok: true, id: "count1" })
  asMock(saveCountItem).mockResolvedValue({ ok: true })
  asMock(finishCount).mockResolvedValue({ ok: true, id: "count1" })
  asMock(loadCountView).mockResolvedValue({ ok: true, view: viewWith("count1", { "ci-rolls": [2, 3] }) })
})
afterEach(cleanup)

describe("OwnerCount", () => {
  it("shows the count list with plain names and no amount to copy", () => {
    render(<OwnerCount data={data()} base="/dashboard/count" />)
    // One room at a time: the list opens where there is something to count.
    expect(screen.getByText("Potato rolls")).toBeTruthy()
    fireEvent.click(screen.getByRole("tab", { name: "Fridge: 0 of 1 done" }))
    expect(screen.getByText("Ground beef")).toBeTruthy()
    expect(screen.getByText("0 of 2 done")).toBeTruthy()
    // The walk it was built from carries last count and cost; the screen does not.
    expect(document.body.textContent).not.toMatch(/144|Sun 30 Nov|\$/)
  })

  it("opens the count on the first save, then saves into it", async () => {
    render(<OwnerCount data={data()} base="/dashboard/count" />)
    fireEvent.click(screen.getByText("Start inventory"))
    fireEvent.change(screen.getByLabelText("Cases"), { target: { value: "2" } })
    fireEvent.click(screen.getByLabelText("+ Bags"))
    fireEvent.click(screen.getByText("Save and next"))
    await waitFor(() => expect(saveCountItem).toHaveBeenCalledTimes(1))
    expect(startCount).toHaveBeenCalledWith("s1", null)
    expect(saveCountItem).toHaveBeenCalledWith({ countId: "count1", countItemId: "ci-rolls", values: [2, 1], was: null, requestId: expect.any(String) })

    // On to beef: a whole number and a quarter. The count is open now, so no second start.
    await screen.findByRole("heading", { name: "Ground beef" })
    fireEvent.change(screen.getByLabelText("Trays of patties"), { target: { value: "1" } })
    fireEvent.click(screen.getAllByText("½")[1])
    fireEvent.click(screen.getByText("Save"))
    await waitFor(() => expect(saveCountItem).toHaveBeenCalledTimes(2))
    expect(startCount).toHaveBeenCalledTimes(1)
    expect(asMock(saveCountItem).mock.calls[1][0]).toEqual({ countId: "count1", countItemId: "ci-beef", values: [0, 1.5], was: null, requestId: expect.any(String) })
  })

  it("does not save an untouched item as zero", async () => {
    render(<OwnerCount data={data()} base="/dashboard/count" />)
    fireEvent.click(screen.getByText("Start inventory"))
    fireEvent.click(screen.getByText("Save and next"))
    expect(await screen.findByText("Enter how many, or tap None on the shelf.")).toBeTruthy()
    expect(saveCountItem).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText("None on the shelf"))
    await waitFor(() => expect(saveCountItem).toHaveBeenCalledWith({ countId: "count1", countItemId: "ci-rolls", values: [0, 0], was: null, requestId: expect.any(String) }))
  })

  it("asks twice before wiping a number that is already there", async () => {
    render(<OwnerCount data={data({ count: { id: "count1", started: "2026-12-06T10:00:00Z" }, items: [{ ...rolls, values: [200, 0] }, beef] })} base="/dashboard/count" />)
    fireEvent.click(screen.getByRole("tab", { name: "Frozen: 1 of 1 done" }))
    fireEvent.click(screen.getByText("Potato rolls"))
    fireEvent.click(screen.getByText("Start over for this item"))
    fireEvent.click(screen.getByText("None on the shelf"))
    expect(saveCountItem).not.toHaveBeenCalled()
    await readable()
    fireEvent.click(screen.getByText("Tap again to save 0 for this item"))
    await waitFor(() => expect(saveCountItem).toHaveBeenCalledWith({ countId: "count1", countItemId: "ci-rolls", values: [0, 0], was: [200, 0], requestId: expect.any(String) }))
  })

  it("asks once about a very big number, then saves it", async () => {
    render(<OwnerCount data={data()} base="/dashboard/count" />)
    fireEvent.click(screen.getByText("Start inventory"))
    fireEvent.change(screen.getByLabelText("Cases"), { target: { value: "200" } })
    fireEvent.click(screen.getByText("Save and next"))
    expect(await screen.findByText("200 Cases is a lot. If that's right, press Save again.")).toBeTruthy()
    expect(saveCountItem).not.toHaveBeenCalled()
    await readable()
    fireEvent.click(screen.getByText("Save and next"))
    await waitFor(() => expect(saveCountItem).toHaveBeenCalledWith({ countId: "count1", countItemId: "ci-rolls", values: [200, 0], was: null, requestId: expect.any(String) }))
  })

  it("keeps a typed decimal in a quarters box, and a chip replaces its fraction", async () => {
    render(<OwnerCount data={data({ items: [beef] })} base="/dashboard/count" />)
    fireEvent.click(screen.getByText("Start inventory"))
    fireEvent.change(screen.getByLabelText("Cases"), { target: { value: "1.5" } })
    expect((screen.getByLabelText("Cases") as HTMLInputElement).value).toBe("1.5")
    // Picking ¾ means one whole case and a part-full one: 1¾, not 2¼.
    fireEvent.click(screen.getAllByText("¾")[0])
    expect(screen.getByText("That is 1¾ Cases")).toBeTruthy()
    // Retyping the whole number keeps the quarter that is picked, and says the total before Save.
    fireEvent.change(screen.getByLabelText("Cases"), { target: { value: "2" } })
    expect(screen.getAllByText("¾")[0].getAttribute("aria-pressed")).toBe("true")
    expect(screen.getByText("That is 2¾ Cases")).toBeTruthy()
    fireEvent.click(screen.getByText("Save"))
    await waitFor(() => expect(saveCountItem).toHaveBeenCalledWith({ countId: "count1", countItemId: "ci-beef", values: [2.75, 0], was: null, requestId: expect.any(String) }))
  })

  it("picks up an open count and what is saved on it", () => {
    render(<OwnerCount data={data({ count: { id: "count9", started: "2026-12-06T10:00:00Z" }, items: [{ ...rolls, values: [3, 2] }, beef] })} base="/m/count" />)
    expect(screen.getByText("1 of 2 done")).toBeTruthy()
    // It opens on the room that still has something to count; the counted room is a tab away.
    expect(screen.getByText("Ground beef")).toBeTruthy()
    fireEvent.click(screen.getByRole("tab", { name: "Frozen: 1 of 1 done" }))
    expect(screen.getByText("3 Cases · 2 Bags")).toBeTruthy()
    expect(screen.getByText("Continue inventory")).toBeTruthy()
  })

  it("says so when the count was already sent from somewhere else", async () => {
    asMock(saveCountItem).mockResolvedValue({ ok: false, error: "This inventory is already finished" })
    asMock(loadCountView).mockResolvedValue({ ok: true, view: viewWith(null, {}) })
    render(<OwnerCount data={data({ count: { id: "count9", started: "2026-12-06T10:00:00Z" } })} base="/dashboard/count" />)
    fireEvent.click(screen.getByText("Start inventory"))
    fireEvent.change(screen.getByLabelText("Cases"), { target: { value: "2" } })
    fireEvent.click(screen.getByText("Save and next"))
    expect(await screen.findByText(/This inventory was already sent/)).toBeTruthy()
    expect(startCount).not.toHaveBeenCalled()
  })

  it("finishes the count and points to what comes next", async () => {
    render(<OwnerCount data={data({ count: { id: "count1", started: "2026-12-06T10:00:00Z" }, items: [{ ...rolls, values: [2, 3] }, beef] })} base="/dashboard/count" />)
    fireEvent.click(screen.getByText("Finish inventory"))
    expect(await screen.findByText("1 item not done yet")).toBeTruthy()
    // It names what is missing, and sending without it takes a second tap.
    expect(screen.getByText(/Ground beef/)).toBeTruthy()
    fireEvent.click(screen.getByText("Send it anyway"))
    expect(finishCount).not.toHaveBeenCalled()
    await readable()
    fireEvent.click(screen.getByText("Tap again to send without 1 item"))
    await waitFor(() => expect(finishCount).toHaveBeenCalledWith("count1"))
    expect(await screen.findByText("See what to order next")).toBeTruthy()
  })

  it("offers nothing to count once this week's count is in", () => {
    render(<OwnerCount data={data({ weekDone: { by: "Levon Gambaryan", day: "Sun, Dec 6" }, count: { id: "stale", started: "2026-12-01T10:00:00Z" } })} base="/dashboard/count" />)
    expect(screen.getByText("This week's inventory is in")).toBeTruthy()
    expect(screen.getByText("Done by Levon Gambaryan on Sun, Dec 6.")).toBeTruthy()
    expect(screen.queryByText("Start inventory")).toBeNull()
    expect(screen.queryByText("Continue inventory")).toBeNull()
    expect(screen.queryByText("Potato rolls")).toBeNull()
  })

  it("changes an item on the week's count after it was sent, with a reason", async () => {
    asMock(changeCountItem).mockResolvedValue({ ok: true, id: "done1" })
    asMock(loadCountView).mockResolvedValue({ ok: true, view: { ...viewWith(null, { "ci-rolls": [2, 1] }), weekDone: { by: "Levon Gambaryan", day: "Sun, Dec 6", countId: "done1" } } })
    render(<OwnerCount data={data({ weekDone: { by: "Levon Gambaryan", day: "Sun, Dec 6" } })} base="/dashboard/count" />)
    fireEvent.click(screen.getByText("Change an item"))
    fireEvent.click(await screen.findByText("Potato rolls"))
    expect(screen.getByText("Sent Sun, Dec 6:")).toBeTruthy()
    fireEvent.change(screen.getByLabelText("Cases"), { target: { value: "4" } })
    fireEvent.click(screen.getByText("Found more"))
    fireEvent.click(screen.getByText("Save the change"))
    await waitFor(() => expect(changeCountItem).toHaveBeenCalledWith({ countId: "done1", countItemId: "ci-rolls", values: [4, 1], was: [2, 1], why: "more", requestId: expect.any(String) }))
    expect(await screen.findByText("Changed")).toBeTruthy()
    // Nothing was opened, saved into or finished.
    expect(startCount).not.toHaveBeenCalled()
    expect(saveCountItem).not.toHaveBeenCalled()
    expect(finishCount).not.toHaveBeenCalled()
  })

  it("shows the week is done when a save is refused for it", async () => {
    asMock(startCount).mockResolvedValue({ ok: false, error: "This week's inventory for this store is already in. The next one opens Monday." })
    asMock(loadCountView).mockResolvedValue({ ok: true, view: { ...viewWith(null, {}), weekDone: { by: null, day: "Sun, Dec 6" } } })
    render(<OwnerCount data={data()} base="/dashboard/count" />)
    fireEvent.click(screen.getByText("Start inventory"))
    fireEvent.change(screen.getByLabelText("Cases"), { target: { value: "2" } })
    fireEvent.click(screen.getByText("Save and next"))
    expect(await screen.findByText("This week's inventory is in")).toBeTruthy()
    expect(saveCountItem).not.toHaveBeenCalled()
  })

  it("still asks which store when none was picked", () => {
    render(<OwnerCount data={data({ picked: false })} base="/dashboard/count" />)
    expect(screen.getByText("pick a store")).toBeTruthy()
  })
})
