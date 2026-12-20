/**
 * The Ask brief reads inventory with no signed-in session (it is rebuilt in
 * the background after a sync), so it goes through the account-scoped read.
 * That read must refuse a store from another account before it queries
 * anything else, and filter its account-owned reads by the account it was
 * given — the tenancy boundary is `accountId`, never the session it lacks.
 */
import { beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("server-only", () => ({}))
const storeFind = vi.fn()
const ingredientFind = vi.fn()
const leadFind = vi.fn()
const linesFind = vi.fn()
const modelFind = vi.fn()
vi.mock("@/lib/prisma", () => ({
  prisma: {
    store: { findUnique: (...a: unknown[]) => storeFind(...a) },
    canonicalIngredient: { findMany: (...a: unknown[]) => ingredientFind(...a) },
    vendorLeadTime: { findMany: (...a: unknown[]) => leadFind(...a) },
    invoiceLineItem: { findMany: (...a: unknown[]) => linesFind(...a) },
    ingredientModelState: { findMany: (...a: unknown[]) => modelFind(...a) },
  },
}))
const getSession = vi.fn()
vi.mock("@/lib/auth-scope", () => ({ getSession: () => getSession() }))
const loadCtx = vi.fn()
vi.mock("@/lib/inventory/store-inventory-context", () => ({
  loadStoreInventoryContext: (...a: unknown[]) => loadCtx(...a),
  runningOnHandFromContext: () => ({ onHand: 0, baseAt: null, partial: false }),
  dailyDepletionRateFromContext: () => ({ ratePerDay: 0, windowDays: 0 }),
}))
vi.mock("@/app/actions/inventory/coverage-health-actions", () => ({ getInventoryCoverageHealth: vi.fn() }))

const { getInventoryStatusForAccount } = await import("@/lib/chat/tools/inventory")

beforeEach(() => {
  vi.clearAllMocks()
  ingredientFind.mockResolvedValue([])
  leadFind.mockResolvedValue([])
  linesFind.mockResolvedValue([])
  modelFind.mockResolvedValue([])
  loadCtx.mockResolvedValue({})
})

describe("getInventoryStatusForAccount", () => {
  it("refuses a store on another account and reads nothing else", async () => {
    storeFind.mockResolvedValue({ id: "s9", name: "Elsewhere", accountId: "acct-B" })
    const r = await getInventoryStatusForAccount("acct-A", { storeId: "s9" })
    expect(r).toEqual({ ok: false, error: "store_not_in_account" })
    expect(ingredientFind).not.toHaveBeenCalled()
    expect(loadCtx).not.toHaveBeenCalled()
  })

  it("reads the account's own store by the account it was given, with no session", async () => {
    storeFind.mockResolvedValue({ id: "s1", name: "Hollywood", accountId: "acct-A" })
    const r = await getInventoryStatusForAccount("acct-A", { storeId: "s1", limit: 5 })
    expect(r).toMatchObject({ storeId: "s1", storeName: "Hollywood", reorderNow: 0, rows: [] })
    expect(getSession).not.toHaveBeenCalled()
    expect(ingredientFind.mock.calls[0][0]).toMatchObject({ where: { accountId: "acct-A" } })
    expect(leadFind.mock.calls[0][0]).toMatchObject({ where: { accountId: "acct-A" } })
    expect(loadCtx.mock.calls[0][0]).toMatchObject({ storeId: "s1", accountId: "acct-A" })
  })
})
