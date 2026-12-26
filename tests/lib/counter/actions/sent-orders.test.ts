// "I sent this order": owner only, this account's store only, sizes from the server's own draft.
import { beforeEach, describe, expect, it, vi } from "vitest"

const h = vi.hoisted(() => ({
  session: null as null | { user: { id: string; accountId: string; role: string } },
  board: null as unknown,
  sentOrder: { findMany: vi.fn(), create: vi.fn(), updateMany: vi.fn() },
}))
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }))
vi.mock("@/lib/auth-scope", () => ({ getSession: async () => h.session }))
vi.mock("@/lib/auth", () => ({ hasOwnerAccess: (r: string) => r === "OWNER" }))
vi.mock("@/lib/prisma", () => ({ prisma: { sentOrder: h.sentOrder } }))
const loadBoard = vi.hoisted(() => vi.fn())
/** What To order's page has saved: every store's draft, or null when it is not there any more. */
const page = vi.hoisted(() => ({ saved: null as unknown }))
vi.mock("@/lib/counter/adapters/inventory-home", () => ({ saved: async (k: string, _a: string, f: () => unknown) => (k === "order" ? page.saved : null) ?? f(), loadStoreOrderBoard: loadBoard }))

import { markOrderSent, undoOrderSent } from "@/lib/counter/actions/sent-orders"

const input = { storeId: "s1", vendor: "Sysco", lines: [{ id: "cups", qty: 2 }] }
beforeEach(() => {
  vi.clearAllMocks()
  h.session = { user: { id: "u1", accountId: "acct", role: "OWNER" } }
  h.sentOrder.findMany.mockResolvedValue([])
  h.sentOrder.create.mockResolvedValue({ id: "o9" })
  page.saved = null
  loadBoard.mockResolvedValue({ stores: [{ id: "s1", vendors: [{ vendor: "Sysco", rows: [{ id: "cups", name: "20 oz cups", buy: { one: "case", noun: "cases" }, per: 720 }] }] }] })
})

describe("markOrderSent", () => {
  it("keeps the order with the draft's own name and size", async () => {
    expect(await markOrderSent(input)).toEqual({ ok: true, id: "o9" })
    expect(loadBoard).toHaveBeenCalledWith("acct", "s1")
    expect(h.sentOrder.create.mock.calls[0][0].data).toEqual({
      accountId: "acct", storeId: "s1", vendorName: "Sysco", createdByUserId: "u1",
      lines: [{ id: "cups", name: "20 oz cups", qty: 2, buy: { one: "case", noun: "cases" }, per: 720 }],
    })
  })

  it("writes nothing for crew, another account's store, an item not on the draft or a second tap", async () => {
    h.session!.user.role = "MANAGER"
    expect((await markOrderSent(input)).ok).toBe(false)
    h.session!.user.role = "OWNER"
    expect((await markOrderSent({ ...input, lines: [{ id: "other", qty: 1 }] })).ok).toBe(false)
    loadBoard.mockResolvedValue(null)
    expect((await markOrderSent(input)).ok).toBe(false)
    h.sentOrder.findMany.mockResolvedValue([{ id: "o1", lines: [{ id: "cups", qty: 2 }] }])
    expect(await markOrderSent(input)).toEqual({ ok: true, id: "o1" })
    expect(h.sentOrder.create).not.toHaveBeenCalled()
  })

  it("checks against the list the page saved, without drafting the store again", async () => {
    page.saved = { stores: [{ id: "s1", vendors: [{ vendor: "Sysco", rows: [{ id: "cups", name: "20 oz cups", buy: { one: "case", noun: "cases" }, per: 720 }] }] }] }
    expect((await markOrderSent(input)).ok).toBe(true)
    expect(loadBoard).not.toHaveBeenCalled()
  })

  it("keeps a second, different order sent right after the first", async () => {
    h.sentOrder.findMany.mockResolvedValue([{ id: "o1", lines: [{ id: "cups", qty: 1 }] }])
    await markOrderSent(input)
    expect(h.sentOrder.create).toHaveBeenCalledTimes(1)
  })
})

it("undoes only this account's order", async () => {
  await undoOrderSent({ id: "o1" })
  expect(h.sentOrder.updateMany.mock.calls[0][0].where).toEqual({ id: "o1", accountId: "acct", undoneAt: null })
})
