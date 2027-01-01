/**
 * Crew words to a flag on the dashboard: what is kept of the model's answer,
 * and what one message writes. The database and the model are stand-ins.
 */
import { beforeEach, describe, expect, it, vi } from "vitest"

const paused = vi.hoisted(() => ({ rows: [] as unknown[] }))
const db = vi.hoisted(() => ({
  countItem: { findMany: vi.fn() },
  notBuying: { findMany: async () => paused.rows },
  alert: { findMany: vi.fn(), createMany: vi.fn(), updateMany: vi.fn(), findUnique: vi.fn() },
}))
vi.mock("@/lib/prisma", () => ({ prisma: db }))
const bust = vi.hoisted(() => vi.fn())
vi.mock("@/lib/cache/cached", () => ({ bustTags: bust }))
const read = vi.hoisted(() => vi.fn())
vi.mock("@/lib/checks/supply-read", async (orig) => ({ ...(await orig<object>()), readSupplies: read }))

import { noteSupplyFromCrew } from "@/lib/checks/supply-note"
import { parseSupplies, supplyMessages } from "@/lib/checks/supply-read"
import { T } from "@/app/checks/[code]/crew-strings"
import { isSupplyAlert, supplyTitle } from "@/lib/checks/supply-words"

const store = { id: "s_vn", name: "Chris N Eddys - Van Nuys", accountId: "acc" }
const now = new Date("2026-12-25T03:00:00Z") // 7 pm Dec 24 at the stores
const say = (text: string, sourceId = "mark:1") =>
  noteSupplyFromCrew({ store, crewName: "Jose R.", text, task: "Restock line", kind: "EVENING", day: "2026-12-24", sourceId }, now)

beforeEach(() => {
  vi.resetAllMocks()
  db.countItem.findMany.mockResolvedValue([
    { canonicalIngredientId: "ing_let", canonicalIngredient: { name: "lettuce green leaf 24ct" } },
    { canonicalIngredientId: "ing_glv", canonicalIngredient: { name: "glove vinyl large" } },
  ])
  db.alert.findMany.mockResolvedValue([])
  db.alert.createMany.mockResolvedValue({ count: 1 })
  db.alert.updateMany.mockResolvedValue({ count: 1 })
})

describe("parseSupplies", () => {
  const answer = (...supplies: object[]) => JSON.stringify({ supplies })
  it("drops an item number that is not on the list and keeps a real one", () => {
    const got = parseSupplies(
      answer({ item: 9, name: "Beef", level: "out", quote: "no hay" }, { item: 1, name: "Lettuce", level: "out", quote: "no hay lechuga" }),
      "Ya no hay lechuga", 2,
    )
    expect(got).toEqual([{ index: 0, name: "Lettuce", level: "out", quote: "no hay lechuga" }])
  })
  it("never shows words crew did not write", () => {
    const [f] = parseSupplies(answer({ item: null, name: "Soap", level: "low", quote: "we need soap urgently" }), "poco jabon", 2)
    expect(f.quote).toBe("poco jabon")
  })
  it("sends the task and the numbered list", () => {
    const [sys, user] = supplyMessages({ text: "out", task: "Refill ketchup", items: ["Lettuce", "Gloves"] })
    expect(sys.content).toContain("2. Gloves")
    expect(JSON.parse(user.content)).toEqual({ task: "Refill ketchup", message: "out" })
  })
})

describe("the one-tap reasons on a task", () => {
  // Crew tapped "Out of supplies" on the tomato task twice and nothing was flagged.
  it("are each named in the rules in the words crew send", () => {
    const [sys] = supplyMessages({ text: "x", task: null, items: [] })
    for (const chip of [...T.en.flagChips, ...T.es.flagChips]) expect(sys.content).toContain(`"${chip}"`)
  })
})

describe("noteSupplyFromCrew", () => {
  it("raises nothing for an item the store is not buying for now, and still does for the rest (#582)", async () => {
    paused.rows = [{ storeId: "s_vn", canonicalIngredientId: "ing_let", canonicalIngredient: { name: "lettuce green leaf 24ct" } }]
    read.mockResolvedValue([{ index: 0, name: "Lettuce", level: "out", quote: "no lettuce" }, { index: 1, name: "Gloves", level: "low", quote: "gloves" }])
    await say("no lettuce, gloves low")
    paused.rows = []
    expect(db.alert.createMany.mock.calls.map(([a]) => a.data[0].targetId)).toEqual(["ing_glv"])
  })
  it("opens one alert, named, dated by the store's day, and refreshes the count", async () => {
    read.mockResolvedValue([{ index: 0, name: "Lettuce", level: "out", quote: "no hay lechuga" }])
    await say("no hay lechuga")
    const [row] = db.alert.createMany.mock.calls[0][0].data
    expect(row).toMatchObject({
      storeId: "s_vn", source: "STORE_CHECK", target: "INGREDIENT", targetId: "ing_let", severity: "CRITICAL",
      title: "Lettuce: out at Van Nuys", dedupeKey: "CREW_SUPPLY:s_vn:ing_let:2026-12-24",
    })
    expect(row.body).toBe("Jose R. wrote “no hay lechuga” on the Night check, Thu Dec 24.")
    expect(isSupplyAlert(row)).toBe(true)
    expect(bust).toHaveBeenCalledWith(["alerts:acc"])
  })
  it("writes nothing for an ordinary message", async () => {
    read.mockResolvedValue([])
    await say("all done, floor was sticky")
    expect(db.alert.createMany).not.toHaveBeenCalled()
    expect(bust).not.toHaveBeenCalled()
  })
  it("updates the open alert when it is said again, and never reads one message twice", async () => {
    const meta = { kind: "crew-supply", name: "Gloves", level: "low", by: "Ana", quote: "last box", at: "", sources: ["mark:1"] }
    db.alert.findMany.mockResolvedValue([{ id: "a1", dedupeKey: "CREW_SUPPLY:s_vn:ing_glv:2026-12-23", metadata: meta }])
    read.mockResolvedValue([{ index: 1, name: "Gloves", level: "out", quote: "no gloves" }])
    await say("no gloves", "mark:1")
    expect(db.alert.updateMany).not.toHaveBeenCalled()
    await say("no gloves", "mark:2")
    expect(db.alert.createMany).not.toHaveBeenCalled()
    const call = db.alert.updateMany.mock.calls[0][0]
    expect(call.where).toEqual({ id: "a1", store: { accountId: "acc" }, status: "OPEN" })
    expect(call.data.dedupeKey).toBe("CREW_SUPPLY:s_vn:ing_glv:2026-12-24")
    expect(call.data).not.toHaveProperty("status")
    expect(call.data).toMatchObject({ title: "Gloves: out at Van Nuys", severity: "CRITICAL", metadata: { sources: ["mark:1", "mark:2"] } })
  })
  it("keeps something off the list as its own name, and offers it next time", async () => {
    read.mockResolvedValue([{ index: null, name: "dish  soap", level: "low", quote: "poco jabon" }])
    await say("poco jabon")
    expect(db.alert.createMany.mock.calls[0][0].data[0]).toMatchObject({ targetId: null, title: "Dish soap: running low at Van Nuys", severity: "WATCH", dedupeKey: "CREW_SUPPLY:s_vn:other-dish-soap:2026-12-24" })
    db.alert.findMany.mockResolvedValue([{ id: "a2", dedupeKey: "CREW_SUPPLY:s_vn:other-dish-soap:2026-12-24", metadata: { kind: "crew-supply", name: "Dish soap", level: "low", sources: [] } }])
    await say("still no soap", "mark:3")
    expect(read.mock.calls[1][0].items).toContain("Dish soap")
  })
  it("leaves the same news closed that day, and reopens it only when low became out", async () => {
    db.alert.createMany.mockResolvedValue({ count: 0 })
    db.alert.findUnique.mockResolvedValue({ id: "a3", metadata: { kind: "crew-supply", name: "Lettuce", level: "low", sources: [] } })
    read.mockResolvedValue([{ index: 0, name: "Lettuce", level: "low", quote: "low" }])
    await say("low on it")
    expect(db.alert.updateMany).not.toHaveBeenCalled()
    read.mockResolvedValue([{ index: 0, name: "Lettuce", level: "out", quote: "out" }])
    await say("out of it", "mark:4")
    expect(db.alert.updateMany.mock.calls[0][0].data.status).toBe("OPEN")
  })
  it("leaves alone a flag the owner closed while the message was being read", async () => {
    db.alert.findMany.mockResolvedValue([{ id: "a1", dedupeKey: "CREW_SUPPLY:s_vn:ing_glv:2026-12-23", metadata: { kind: "crew-supply", name: "Gloves", level: "out", sources: [] } }])
    db.alert.updateMany.mockResolvedValue({ count: 0 })
    read.mockResolvedValue([{ index: 1, name: "Gloves", level: "out", quote: "no gloves" }])
    await say("no gloves", "mark:5")
    expect(db.alert.updateMany).toHaveBeenCalledTimes(1)
    expect(db.alert.createMany).not.toHaveBeenCalled()
  })
  it("does not turn a tool into the food in its name", async () => {
    db.countItem.findMany.mockResolvedValue([{ canonicalIngredientId: "ing_tom", canonicalIngredient: { name: "tomato 5x6" } }])
    read.mockResolvedValue([{ index: null, name: "Tomato slicer", level: "missing", quote: "slicer is missing" }])
    await say("slicer is missing")
    expect(db.alert.createMany.mock.calls[0][0].data[0]).toMatchObject({ targetId: null, title: "Tomato slicer: missing at Van Nuys" })
  })
  it("never throws into the crew's request", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    read.mockRejectedValue(new Error("down"))
    await expect(say("out of cups")).resolves.toBeUndefined()
  })
})

it("titles lead with the thing", () => expect(supplyTitle("Mop", "missing", "Glendale")).toBe("Mop: missing at Glendale"))
