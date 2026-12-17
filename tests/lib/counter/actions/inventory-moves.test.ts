// Moves between stores: owners only, both stores on the caller's account,
// the walk's own box arithmetic, one write and one revalidate.
import { beforeEach, describe, expect, it, vi } from "vitest"

const revalidatePath = vi.hoisted(() => vi.fn())
vi.mock("next/cache", () => ({ revalidatePath }))
const role = vi.hoisted(() => ({ owner: true }))
vi.mock("@/lib/auth", () => ({ hasOwnerAccess: () => role.owner }))
vi.mock("@/lib/auth-scope", () => ({
  getSession: vi.fn(async () => ({ user: { id: "u1", accountId: "acct-A", role: role.owner ? "OWNER" : "MANAGER" } })),
}))
const db = vi.hoisted(() => ({
  store: { findMany: vi.fn() },
  countItem: { findFirst: vi.fn() },
  canonicalIngredient: { findFirst: vi.fn() },
  stockTransfer: { create: vi.fn(), deleteMany: vi.fn() },
  stockTransferDismissal: { upsert: vi.fn() },
}))
vi.mock("@/lib/prisma", () => ({ prisma: db }))
const finished = vi.hoisted(() => vi.fn())
vi.mock("@/lib/counter/adapters/inventory-plain", () => ({ loadFinished: finished }))

import { dismissMoveHint, recordMove, undoMove } from "@/lib/counter/actions/inventory-moves"

const count = (id: string, storeId: string, flowAt: string) => ({ id, storeId, at: flowAt, doneAt: flowAt, flowAt, by: null, minutes: null, late: false })

beforeEach(() => {
  vi.clearAllMocks()
  role.owner = true
  // Both stores are the caller's unless a test says otherwise.
  db.store.findMany.mockImplementation(async (args: { where: { id: { in: string[] }; accountId: string } }) =>
    args.where.accountId === "acct-A" ? args.where.id.in.filter((id) => id === "s_hw" || id === "s_gl").map((id) => ({ id })) : [],
  )
  db.countItem.findFirst.mockResolvedValue({
    layers: [{ label: "Cases", qty: 6, of: "Bags", per: 72 }, { label: "Bags", qty: 12, of: "each", per: 12 }, { label: "Loose (each)", qty: 1, of: "each", per: 1 }],
    canonicalIngredient: { recipeUnit: "each" },
  })
  db.stockTransfer.create.mockResolvedValue({ id: "t1" })
  db.stockTransfer.deleteMany.mockResolvedValue({ count: 1 })
  db.canonicalIngredient.findFirst.mockResolvedValue({ id: "rolls" })
  db.stockTransferDismissal.upsert.mockResolvedValue({ id: "d1" })
  // Newest first, as `loadFinished` gives them: Hollywood's weeks Nov 30–Dec 7 and Dec 7–Dec 14; Glendale's a few hours off.
  finished.mockResolvedValue([
    count("h3", "s_hw", "2026-12-14T06:00:00.000Z"),
    count("g3", "s_gl", "2026-12-14T05:00:00.000Z"),
    count("h2", "s_hw", "2026-12-07T06:00:00.000Z"),
    count("g2", "s_gl", "2026-12-07T05:00:00.000Z"),
    count("h1", "s_hw", "2026-11-30T06:00:00.000Z"),
  ])
})

const input = (o: Partial<Parameters<typeof recordMove>[0]> = {}): Parameters<typeof recordMove>[0] => ({
  fromStoreId: "s_hw", toStoreId: "s_gl", ingredientId: "rolls", countItemId: "ci_rolls", values: [5, 0, 0], weekId: null, when: "this", source: "button", ...o,
})

describe("recordMove", () => {
  it("turns 5 cases into 360 buns the way the walk does, and saves it in the week on screen at both stores", async () => {
    expect(await recordMove(input())).toEqual({ ok: true, id: "t1" })
    const data = db.stockTransfer.create.mock.calls[0][0].data
    expect(data).toMatchObject({
      fromStoreId: "s_hw", toStoreId: "s_gl", canonicalIngredientId: "rolls", qty: 360, source: "button", createdByUserId: "u1",
      entered: { countItemId: "ci_rolls", parts: [{ label: "Cases", qty: 5 }] },
    })
    // Inside Hollywood's latest week, Dec 7 06:00 to Dec 14 06:00, and Glendale's Dec 7 05:00 to Dec 14 05:00.
    const at: Date = data.occurredAt
    expect(at >= new Date("2026-12-07T06:00:00Z") && at < new Date("2026-12-14T05:00:00Z")).toBe(true)
    // One revalidate of the section: desk and phone.
    expect(revalidatePath).toHaveBeenCalledTimes(2)
    // The item and both stores are read through the account.
    expect(db.countItem.findFirst.mock.calls[0][0].where).toMatchObject({ id: "ci_rolls", accountId: "acct-A", canonicalIngredientId: "rolls" })
    expect(db.store.findMany.mock.calls[0][0].where).toEqual({ id: { in: ["s_hw", "s_gl"] }, accountId: "acct-A" })
  })

  it("Last week goes in the week before the one on screen", async () => {
    await recordMove(input({ when: "last", weekId: "h3" }))
    const at: Date = db.stockTransfer.create.mock.calls[0][0].data.occurredAt
    // Inside Hollywood's week before; Glendale has no inventory before Dec 7, so where they overlap is that week's last hour.
    expect(at >= new Date("2026-11-30T06:00:00Z") && at < new Date("2026-12-07T06:00:00Z")).toBe(true)
    expect(at.toISOString()).toBe("2026-12-07T05:30:00.000Z")
  })

  it("refuses a store that is not on the account, and writes nothing", async () => {
    expect(await recordMove(input({ toStoreId: "s_other" }))).toEqual({ ok: false, error: "That store is not on this account." })
    expect(db.stockTransfer.create).not.toHaveBeenCalled()
    expect(revalidatePath).not.toHaveBeenCalled()
  })

  it("refuses the same store at both ends", async () => {
    expect(await recordMove(input({ toStoreId: "s_hw" }))).toMatchObject({ ok: false, error: expect.stringMatching(/same store/) })
    expect(db.stockTransfer.create).not.toHaveBeenCalled()
  })

  it("refuses nothing moved", async () => {
    expect(await recordMove(input({ values: [0, 0, 0] }))).toMatchObject({ ok: false, error: "Enter how many cases or bags were moved." })
    expect(db.stockTransfer.create).not.toHaveBeenCalled()
  })

  it("refuses a box with no size: how much moved is not known", async () => {
    db.countItem.findFirst.mockResolvedValue({ layers: [{ label: "Trays", qty: 0, of: "each", unsized: true, per: 0 }], canonicalIngredient: { recipeUnit: "each" } })
    expect(await recordMove(input({ values: [3] }))).toMatchObject({ ok: false, error: expect.stringMatching(/3 Trays has no size yet/) })
    expect(db.stockTransfer.create).not.toHaveBeenCalled()
  })

  it("refuses values that no longer fit the item's boxes", async () => {
    expect(await recordMove(input({ values: [5] }))).toMatchObject({ ok: false })
    expect(db.stockTransfer.create).not.toHaveBeenCalled()
  })

  it("refuses a store with no week to put it in", async () => {
    finished.mockResolvedValue([count("h3", "s_hw", "2026-12-14T06:00:00.000Z")])
    expect(await recordMove(input())).toMatchObject({ ok: false, error: expect.stringMatching(/two finished inventories/) })
  })

  it("a Did this move? Yes keeps the time it was asked with, and says where it came from", async () => {
    await recordMove(input({ source: "hint", at: "2026-12-10T12:00:00.000Z" }))
    expect(db.stockTransfer.create.mock.calls[0][0].data).toMatchObject({ source: "hint", occurredAt: new Date("2026-12-10T12:00:00.000Z") })
    expect(finished).not.toHaveBeenCalled()
  })

  it("is for owners only", async () => {
    role.owner = false
    expect(await recordMove(input())).toMatchObject({ ok: false })
    expect(db.store.findMany).not.toHaveBeenCalled()
    expect(db.stockTransfer.create).not.toHaveBeenCalled()
  })
})

describe("undoMove", () => {
  it("takes the move away through both stores' account, with one revalidate", async () => {
    expect(await undoMove({ moveId: "t1" })).toEqual({ ok: true })
    expect(db.stockTransfer.deleteMany.mock.calls[0][0].where).toEqual({ id: "t1", fromStore: { accountId: "acct-A" }, toStore: { accountId: "acct-A" } })
    expect(revalidatePath).toHaveBeenCalledTimes(2)
  })

  it("says so when there is nothing on this account to undo", async () => {
    db.stockTransfer.deleteMany.mockResolvedValue({ count: 0 })
    expect(await undoMove({ moveId: "t-other" })).toEqual({ ok: false, error: "That move is already gone." })
    expect(revalidatePath).not.toHaveBeenCalled()
  })
})

describe("dismissMoveHint", () => {
  const no = { fromStoreId: "s_hw", toStoreId: "s_gl", ingredientId: "rolls", weekKey: "2026-12-07" }
  it("keeps the No for that item, those stores and that week, once", async () => {
    expect(await dismissMoveHint(no)).toEqual({ ok: true })
    const key = { fromStoreId: "s_hw", toStoreId: "s_gl", canonicalIngredientId: "rolls", weekKey: "2026-12-07" }
    expect(db.stockTransferDismissal.upsert).toHaveBeenCalledWith({
      where: { fromStoreId_toStoreId_canonicalIngredientId_weekKey: key },
      create: { ...key, createdByUserId: "u1" },
      update: {},
    })
    expect(revalidatePath).toHaveBeenCalledTimes(2)
  })
  it("refuses another account's store and a week that is not a Monday", async () => {
    expect(await dismissMoveHint({ ...no, toStoreId: "s_other" })).toMatchObject({ ok: false, error: "That store is not on this account." })
    expect(await dismissMoveHint({ ...no, weekKey: "2026-12-08" })).toMatchObject({ ok: false })
    expect(db.stockTransferDismissal.upsert).not.toHaveBeenCalled()
  })
})
