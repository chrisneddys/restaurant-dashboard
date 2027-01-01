import { beforeEach, describe, expect, it, vi } from "vitest"

const who = vi.hoisted(() => ({ session: null as unknown, owner: true }))
const db = vi.hoisted(() => ({
  $executeRaw: vi.fn(), $transaction: vi.fn(async (w: unknown): Promise<unknown> => w),
  store: { findFirst: vi.fn() }, canonicalIngredient: { findMany: vi.fn() },
  notBuying: { findFirst: vi.fn(), createMany: vi.fn(), deleteMany: vi.fn() }, alert: { updateMany: vi.fn() },
  countItem: { findFirst: vi.fn(), findMany: vi.fn(), update: vi.fn((a: unknown) => a), updateMany: vi.fn(), delete: vi.fn((a: unknown) => a) },
}))
const savePack = vi.hoisted(() => vi.fn())
vi.mock("@/lib/prisma", () => ({ prisma: db }))
vi.mock("@/lib/auth", () => ({ hasOwnerAccess: () => who.owner }))
vi.mock("@/lib/auth-scope", () => ({ getSession: async () => who.session }))
vi.mock("@/lib/cache/cached", () => ({ bustTags: vi.fn() }))
vi.mock("@/lib/checks/state-gate", () => ({ bumpChecksGen: vi.fn() }))
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }))
vi.mock("@/lib/inventory/pack-save", () => ({ savePack }))

import { orderCountItems, restoreCountItem, setCountItemDetails, setNotBuying } from "@/lib/counter/actions/count-list"

const LAYERS = [{ label: "Cases", qty: 6, of: "Sleeves", quarters: false, per: 960 }, { label: "Sleeves", qty: 160, of: "each", quarters: false, per: 160 }]
const cheese = { id: "a", area: "walk_in", layers: LAYERS, canonicalIngredientId: "i1", canonicalIngredient: { recipeUnit: "each" } }

beforeEach(() => {
  vi.clearAllMocks()
  who.session = { user: { id: "u", accountId: "acct", role: "OWNER" } }
  who.owner = true
  db.countItem.findFirst.mockResolvedValue(cheese)
  db.countItem.findMany.mockResolvedValue([])
})

describe("the order of the walk", () => {
  it("writes a whole place in one statement, on the caller's account only", async () => {
    db.$executeRaw.mockResolvedValue(2)
    expect(await orderCountItems(["b", "a"])).toEqual({ ok: true })
    expect(db.$executeRaw).toHaveBeenCalledTimes(1)
    const [sql, ...values] = db.$executeRaw.mock.calls[0]
    expect((sql as string[]).join("?")).toContain('c."accountId" = ?')
    expect(values.at(-1)).toBe("acct")
  })
  it("refuses nothing of theirs, the same item twice, and anyone who is not an owner", async () => {
    db.$executeRaw.mockResolvedValue(0)
    expect((await orderCountItems(["other"])).ok).toBe(false)
    expect((await orderCountItems(["a", "a"])).ok).toBe(false)
    who.owner = false
    expect((await orderCountItems(["a"])).ok).toBe(false)
    expect((await restoreCountItem("a")).ok).toBe(false)
    expect((await setCountItemDetails({ id: "a", area: "dry" })).ok).toBe(false)
    expect(db.$executeRaw).toHaveBeenCalledTimes(1)
  })
})

describe("names and more", () => {
  type Row = { data: { layers: Array<{ label: string; qty: number; of: string; per: number; quarters: boolean; say?: boolean }> } }
  const sizes = (l: Array<{ label: string; qty: number; of: string; per: number }>) => l.map(({ label, qty, of, per }) => ({ label, qty, of, per }))
  it("turns part of one on for one box and leaves every size alone", async () => {
    expect(await setCountItemDetails({ id: "a", quarters: [true, false] })).toEqual({ ok: true })
    const { layers } = (db.countItem.update.mock.calls[0][0] as Row).data
    expect(layers.map((l: { quarters: boolean }) => l.quarters)).toEqual([true, false])
    expect(sizes(layers)).toEqual(sizes(LAYERS))
    expect(savePack).not.toHaveBeenCalled()
  })
  it("says it in the picked box in every place it is kept, without touching a different size there", async () => {
    db.countItem.findMany.mockResolvedValue([{ id: "b", area: "dry", active: true, layers: [{ label: "Sleeves", qty: 150, of: "each", per: 150 }] }])
    expect(await setCountItemDetails({ id: "a", say: "Sleeves" })).toEqual({ ok: true })
    expect(savePack.mock.calls[0][2]).toEqual({ recipeUnitsPerCase: null, innerPacksPerCase: null, factors: [] })
    const [other, own] = db.countItem.update.mock.calls.map((c) => (c[0] as Row).data.layers)
    expect(other).toMatchObject([{ label: "Sleeves", qty: 150, per: 150, say: true }])
    expect(sizes(own)).toEqual(sizes(LAYERS))
    expect(own.map((l: { say?: boolean }) => Boolean(l.say))).toEqual([false, true])
  })
  it("refuses boxes that have changed since", async () => {
    expect((await setCountItemDetails({ id: "a", say: "Tubs" })).ok).toBe(false)
    expect((await setCountItemDetails({ id: "a", quarters: [true] })).ok).toBe(false)
    expect(db.countItem.update).not.toHaveBeenCalled()
  })
  it("refuses a place it is already in, old area names included", async () => {
    db.countItem.findMany.mockResolvedValue([{ id: "b", area: "freezer", active: true, layers: LAYERS }])
    expect(await setCountItemDetails({ id: "a", area: "frozen" })).toMatchObject({ ok: false })
  })
})

describe("not buying for now (#582)", () => {
  const tap = (paused: boolean) => setNotBuying({ ingredientId: "i1", storeId: "s1", paused })
  beforeEach(() => {
    db.$transaction.mockImplementation(async (fn) => (fn as (tx: typeof db) => unknown)(db))
    db.store.findFirst.mockResolvedValue({ id: "s1" })
    const fresh = { category: "Produce", recipeUnit: "lb" }
    // The same tomatoes from a second vendor, and paste, which only shares the everyday name.
    db.canonicalIngredient.findMany.mockResolvedValue([{ id: "i1", name: "imported fresh tomato bulk", ...fresh }, { id: "i2", name: "tomato 5x6", ...fresh }, { id: "paste", name: "tomato paste heinz", category: "Dry Goods", recipeUnit: "lb" }])
    db.notBuying.findFirst.mockResolvedValue(null)
  })
  it("saves it, twins on file included, and closes that item's open crew alerts at that store only", async () => {
    expect(await tap(true)).toEqual({ ok: true })
    expect(db.canonicalIngredient.findMany.mock.calls[0][0].where).toEqual({ accountId: "acct" })
    expect(db.notBuying.createMany.mock.calls[0][0].data.map((d: { storeId: string; canonicalIngredientId: string }) => [d.storeId, d.canonicalIngredientId])).toEqual([["s1", "i1"], ["s1", "i2"]])
    expect(db.alert.updateMany.mock.calls[0][0]).toMatchObject({ where: { storeId: "s1", targetId: { in: ["i1", "i2"] }, status: "OPEN" }, data: { status: "ACKNOWLEDGED" } })
  })
  it("undoes a slip with its alerts, and leaves old alerts closed after a real pause", async () => {
    const since = new Date()
    db.notBuying.findFirst.mockResolvedValue({ since })
    await tap(false)
    expect(db.notBuying.deleteMany).toHaveBeenCalledTimes(1)
    expect(db.alert.updateMany.mock.calls[0][0]).toMatchObject({ where: { acknowledgedAt: since }, data: { status: "OPEN" } })
    db.notBuying.findFirst.mockResolvedValue({ since: new Date(Date.now() - 86_400_000) })
    await tap(false)
    expect(db.alert.updateMany).toHaveBeenCalledTimes(1)
  })
  it("refuses another account's store and anyone who is not an owner", async () => {
    db.store.findFirst.mockResolvedValue(null)
    expect((await tap(true)).ok).toBe(false)
    expect(db.store.findFirst.mock.calls[0][0].where).toEqual({ id: "s1", accountId: "acct" })
    who.owner = false
    expect((await tap(true)).ok).toBe(false)
    expect(db.notBuying.createMany).not.toHaveBeenCalled()
  })
})
