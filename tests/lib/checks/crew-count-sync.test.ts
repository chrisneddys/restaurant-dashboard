import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { CountSync, shownValues, waitingOnPhone, type CrewCountApi } from "@/app/checks/[code]/inventory/count-sync"
import { nextStop, stopsOf } from "@/app/checks/[code]/inventory/stops"
import { shelfGroups, unitKind } from "@/app/checks/[code]/inventory/unit-art"
import { ITEMS, pretend } from "../../components/count-flow-kit"

/** What the crew phone keeps and sends: nothing typed may be lost, sent twice, or put over someone else's number. */
const box = () => {
  const m = new Map<string, string>()
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k), size: () => m.size }
}
const settle = () => vi.advanceTimersByTimeAsync(0)
const down = () => Promise.reject(new TypeError("Failed to fetch"))

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

function phone(p = pretend(), store = box()) {
  const api = p.api as unknown as CrewCountApi
  const sync = new CountSync("gl", p.view(), api, store)
  const hooks = { onSignedOut: vi.fn(), onBack: vi.fn(), onFirst: vi.fn() }
  sync.listen(hooks)
  sync.start()
  return { p, store, sync, hooks }
}

describe("the crew phone's outbox", () => {
  it("shows an item as done at once, and forgets it once the server has it", async () => {
    const { p, store, sync } = phone()
    sync.put("fries", [2, 3])
    expect(shownValues(sync.get()).fries).toEqual([2, 3])
    expect(waitingOnPhone(store, "gl")).toBe(1)
    await settle()
    expect(p.state.saved.fries).toEqual([2, 3])
    expect(store.size()).toBe(0)
  })

  it("keeps entries with no signal and sends each one once when it is back", async () => {
    const { p, store, sync, hooks } = phone()
    p.api.save.mockImplementationOnce(down)
    sync.put("fries", [1, 0])
    sync.put("rolls", [0, 4])
    await settle()
    expect(sync.get().offline).toBe(true)
    expect(waitingOnPhone(store, "gl")).toBe(2)
    await vi.advanceTimersByTimeAsync(2_100)
    expect(p.state.saved).toEqual({ fries: [1, 0], rolls: [0, 4] })
    expect(sync.get().offline).toBe(false)
    expect(hooks.onBack).toHaveBeenCalledWith(2, false)
  })

  it("sends what a closed page left behind when the link is opened again", async () => {
    const p = pretend()
    const first = phone(p)
    p.api.save.mockImplementationOnce(down)
    first.sync.put("fries", [5, 0])
    await settle()
    first.sync.stop()
    const again = phone(p, first.store)
    expect(shownValues(again.sync.get()).fries).toEqual([5, 0])
    await settle()
    expect(p.state.saved.fries).toEqual([5, 0])
  })

  it("keeps trying Send while the server has trouble, waiting longer each time", async () => {
    const { p, sync } = phone()
    sync.put("fries", [2, 3])
    await settle()
    const busy = async () => ({ ok: false as const, error: "Busy", again: true })
    p.api.finish.mockImplementationOnce(busy as never).mockImplementationOnce(busy as never)
    sync.finish()
    await settle()
    expect(sync.get()).toMatchObject({ finishing: true, finishError: "Busy", sentAt: null })
    await vi.advanceTimersByTimeAsync(2_100)
    expect(p.api.finish).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(2_100)
    expect(p.api.finish).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(2_100)
    expect(sync.get()).toMatchObject({ finishing: false, finishError: "" })
    expect(sync.get().sentAt).not.toBeNull()
  })

  it("does not open a new week's inventory with numbers entered for the week before", async () => {
    const p = pretend()
    const at = (endDay: string) => ({ ...p.view(), week: { endDay } }) as never
    p.api.refresh.mockImplementation(async () => at("2026-12-27"))
    const sync = new CountSync("gl", at("2026-12-20"), p.api as unknown as CrewCountApi, box())
    sync.start()
    p.api.save.mockImplementationOnce(down)
    sync.put("fries", [4, 0])
    await settle()
    await vi.advanceTimersByTimeAsync(2_100)
    expect(p.api.save).toHaveBeenCalledTimes(1)
    expect(sync.get()).toMatchObject({ pending: {}, oldWeek: "2026-12-20" })
  })

  it("does not write twice when the save landed but its answer was lost", async () => {
    const { p, sync } = phone()
    const real = p.api.save.getMockImplementation()!
    p.api.save.mockImplementationOnce(async (i) => {
      await real(i)
      return down()
    })
    sync.put("fries", [2, 0])
    await settle()
    // Corrected before the signal came back: it lands on this phone's own first save.
    sync.put("fries", [3, 0])
    await vi.advanceTimersByTimeAsync(2_100)
    expect(p.state.saved.fries).toEqual([3, 0])
    expect(sync.get().kept).toEqual({})
  })

  it("never overwrites someone else: their number stands and ours is kept to look at", async () => {
    const { p, sync } = phone()
    p.state.saved.fries = [9, 0]
    sync.put("fries", [2, 0])
    sync.finish()
    await settle()
    expect(p.state.saved.fries).toEqual([9, 0])
    expect(shownValues(sync.get()).fries).toEqual([9, 0])
    expect(sync.get().kept.fries).toMatchObject({ values: [2, 0], why: "moved" })
    expect(p.api.finish).not.toHaveBeenCalled()
  })

  it("sends the inventory by itself after the last save, also when both waited for signal", async () => {
    const { p, sync, hooks } = phone()
    p.api.save.mockImplementationOnce(down)
    sync.put("fries", [2, 0])
    sync.finish()
    await settle()
    expect(p.api.finish).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(2_100)
    expect(p.state.sent).toBe(true)
    expect(sync.get().sentAt).toMatchObject({ items: 1 })
    expect(hooks.onBack).toHaveBeenCalledWith(1, true)
  })

  it("keeps the numbers when someone else sent the inventory first", async () => {
    const { p, sync } = phone(pretend({ open: true }))
    p.state.sent = true
    sync.put("fries", [2, 0])
    await settle()
    expect(sync.get().closedByOther).toBe(true)
    expect(sync.get().kept.fries).toEqual({ values: [2, 0], why: "closed" })
  })

  it("asks for the PIN again when the pass has timed out, with the entry still on the phone", async () => {
    const { p, store, sync, hooks } = phone()
    p.api.save.mockResolvedValueOnce({ ok: false, error: "", signedOut: true })
    sync.put("fries", [2, 0])
    await settle()
    expect(hooks.onSignedOut).toHaveBeenCalled()
    expect(waitingOnPhone(store, "gl")).toBe(1)
  })
})

describe("what comes next", () => {
  it("goes down the list, then back up for what was missed, leaving skipped items for the last look", () => {
    const stops = stopsOf(ITEMS)
    expect(nextStop(stops, {}, "fries")?.id).toBe("rolls")
    expect(nextStop(stops, { rolls: [1] }, "fries")?.id).toBe("beef")
    expect(nextStop(stops, {}, "syrup")?.id).toBe("fries")
    expect(nextStop(stops, {}, "syrup", ["fries"])?.id).toBe("rolls")
    expect(nextStop(stops, {}, "syrup", ITEMS.map((i) => i.id))).toBeNull()
  })
})

describe("the shelf drawing", () => {
  it("draws every unit when they fit and says how many more when they don't", () => {
    expect(shelfGroups(["Cases", "Bags"], [2, 3]).map((g) => [g.show, g.more])).toEqual([[2, 0], [3, 0]])
    const [cases] = shelfGroups(["Cases"], [400])
    expect(cases.more).toBeGreaterThan(0)
    expect(cases.show + cases.more).toBe(400)
  })
  it("draws a part-full one", () => {
    expect(shelfGroups(["Cases"], [1.5])[0]).toMatchObject({ whole: 1, part: 0.5 })
  })
  it("knows a bag from a case", () => expect(unitKind("Bags")).not.toBe(unitKind("Cases")))
})
