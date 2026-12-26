import { beforeEach, describe, expect, it, vi } from "vitest"

const db = vi.hoisted(() => ({
  countItem: { findFirst: vi.fn() },
  stockCountLine: { findFirst: vi.fn() },
  alert: { findFirst: vi.fn(), updateMany: vi.fn(), createMany: vi.fn() },
}))
vi.mock("@/lib/prisma", () => ({ prisma: db }))
const redis = vi.hoisted(() => ({ client: null as null | { set: ReturnType<typeof vi.fn> } }))
vi.mock("@/lib/cache/redis", () => ({ getRedis: () => redis.client, redisWithin: (p: unknown) => p }))
vi.mock("@/lib/cache/cached", () => ({ bustTags: vi.fn() }))

import { farFromLast } from "@/lib/checks/count-far"
import { askForMore, farOnCount } from "@/lib/checks/count-help"
import type { CrewStore } from "@/lib/checks/crew"
import { placeOf } from "@/lib/inventory/places"
import { pressKey, type Entry } from "@/app/checks/[code]/inventory/keypad"

const layers = [
  { label: "Cases", qty: 6, of: "Bags", per: 24, quarters: false },
  { label: "Bags", qty: 4, of: "lb", per: 4, quarters: false },
]
const store = { id: "s1", name: "Glendale", accountId: "acc1" } as CrewStore
beforeEach(() => {
  vi.resetAllMocks()
  const kept = new Set<string>()
  redis.client = { set: vi.fn(async (key: string) => (kept.has(key) ? null : (kept.add(key), "OK"))) }
})

describe("far from last time", () => {
  it("speaks up for a slip, and not for an ordinary week", () => {
    expect(farFromLast(layers, [20, 0], [3, 0])).toBe("more")
    expect(farFromLast(layers, [1, 0], [8, 0])).toBe("less")
    expect(farFromLast(layers, [5, 0], [8, 0])).toBeNull()
    expect(farFromLast(layers, [3, 0], [1, 0])).toBeNull()
  })
  it("says nothing about none left, or with nothing to go by", () => {
    expect(farFromLast(layers, [0, 0], [8, 0])).toBeNull()
    expect(farFromLast(layers, [9, 0], null)).toBeNull()
    expect(farFromLast(layers, [9, 0], [1])).toBeNull()
  })
  const far = (now: number[]) => {
    db.countItem.findFirst.mockResolvedValue({ layers: [{ label: "Cases", qty: 24, of: "lb" }], canonicalIngredient: { recipeUnit: "lb" } })
    db.stockCountLine.findFirst.mockResolvedValueOnce({ breakdown: { i1: now } }).mockResolvedValueOnce({ breakdown: { i1: [2] } })
    return farOnCount(store, "c1", "i1")
  }
  it("answers once per inventory and item, so saving again finds nothing out", async () => {
    // "Not far" is an answer too.
    expect(await far([3])).toBeNull()
    expect(await far([20])).toBeNull()
    expect(redis.client!.set).toHaveBeenCalledWith("count-far:c1:i1", 1, { nx: true, ex: 864_000 })
  })
  it("says nothing with no Redis to remember it, or one that fails", async () => {
    redis.client = null
    expect(await far([20])).toBeNull()
    redis.client = { set: vi.fn().mockRejectedValue(new Error("down")) }
    expect(await far([20])).toBeNull()
  })
  it("answers crew with one word, read from what they saved, inside their own account", async () => {
    db.countItem.findFirst.mockResolvedValue({ layers: [{ label: "Cases", qty: 24, of: "lb" }], canonicalIngredient: { recipeUnit: "lb" } })
    db.stockCountLine.findFirst.mockResolvedValueOnce({ breakdown: { i1: [20] } }).mockResolvedValueOnce({ breakdown: { i1: [2] } })
    expect(await farOnCount(store, "c1", "i1")).toBe("more")
    expect(db.countItem.findFirst.mock.calls[0][0].where).toMatchObject({ id: "i1", accountId: "acc1" })
    for (const [q] of db.stockCountLine.findFirst.mock.calls) expect(q.where.stockCount).toMatchObject({ storeId: "s1", store: { accountId: "acc1" } })
  })
})

describe("ask for more", () => {
  it("puts one alert on the owner's list, and moves it on when asked again", async () => {
    db.countItem.findFirst.mockResolvedValue({ canonicalIngredientId: "ing1", canonicalIngredient: { name: "packer lettuce boston hydroponic" } })
    db.alert.findFirst.mockResolvedValueOnce(null)
    expect(await askForMore(store, "Ana", "i1")).toBe(true)
    expect(db.alert.createMany.mock.calls[0][0].data[0]).toMatchObject({ storeId: "s1", target: "INGREDIENT", targetId: "ing1", dedupeKey: expect.stringMatching(/^CREW_SUPPLY:s1:ing1:/) })
    db.alert.findFirst.mockResolvedValueOnce({ id: "a1", metadata: null })
    expect(await askForMore(store, "Ana", "i1")).toBe(true)
    expect(db.alert.createMany).toHaveBeenCalledTimes(1)
    expect(db.alert.updateMany.mock.calls[0][0].where).toMatchObject({ id: "a1", store: { accountId: "acc1" } })
  })
  it("is refused for an item that is not on this account's list", async () => {
    db.countItem.findFirst.mockResolvedValue(null)
    expect(await askForMore(store, "Ana", "nope")).toBe(false)
    expect(db.alert.createMany).not.toHaveBeenCalled()
  })
})

describe("where an item is", () => {
  it("comes from its section, old names and new", () => {
    expect(["frozen", "freezer", "fridge", "walk_in", "dry", "packaging", "cleaning", "drinks", "line"].map((area) => placeOf({ area, name: "Thing" })))
      .toEqual(["freezer", "freezer", "fridge", "fridge", "dry", "dry", "dry", "drinks", "line"])
  })
  it("takes a drink to Drinks, and leaves its cup and its dessert syrup", () => {
    expect(placeOf({ area: "dry", name: "Mexican Coke" })).toBe("drinks")
    expect(placeOf({ area: "dry", name: "Soda cups" })).toBe("dry")
    expect(placeOf({ area: "dry", name: "Chocolate syrup" })).toBe("dry")
  })
})

describe("the pad", () => {
  const type = (keys: string, from: Entry = { n: 7, fresh: true, point: null }) => keys.split(" ").reduce(pressKey, from).n
  it("replaces what is there with the first digit, then adds to it", () => {
    expect(type("1 2")).toBe(12)
    expect(type("1 2 del")).toBe(1)
    expect(type("9 9 9 9 9")).toBe(9999)
  })
  it("goes round the parts, and keeps the whole number", () => {
    expect(type("3 half")).toBe(3.5)
    expect(type("3 half half")).toBe(3.25)
    expect(type("3 half half half")).toBe(3.75)
    expect(type("3 half half half half")).toBe(3)
  })
  it("reads 1, point, 5 as 1.5, never 15", () => {
    expect(type("1 . 5")).toBe(1.5)
    expect(type("1 . 5 del")).toBe(1)
    expect(type(". 2 5")).toBe(0.25)
  })
})
