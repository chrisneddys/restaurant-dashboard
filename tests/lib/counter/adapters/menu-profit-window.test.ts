/*
 * Menu profit reads exactly the page's range.
 *
 * `getMenuEngineering` reads `[asOf − lookbackDays, asOf]` with both ends
 * included, so `lookbackDays` is the day count MINUS ONE. The Profit page
 * passed the day count itself, so a 30-day range classified 31 days of sales
 * while `loadStatement` beside it — the page's own total sales and food cost —
 * read 30. `adapters/analytics.ts` already passed `days − 1`.
 */
import { describe, it, expect, vi } from "vitest"

vi.mock("@/app/actions/forecasts/menu-engineering-actions", () => ({
  getMenuEngineering: vi.fn(async () => null),
}))
vi.mock("@/lib/account-stores", () => ({
  getScopedStores: vi.fn(async (_a: string, id: string | null) => [{ id: id ?? "holly" }]),
}))
vi.mock("@/app/actions/store/pnl-actions", () => ({
  getSalesAndCogsRow: vi.fn(async () => ({ totalSales: 0, cogsRow: [] })),
}))
// The saved load (`loadMenuProfit` in `adapters/menu-profit.ts`) checks the session the wrapped loads
// would have checked; Redis is off, so it calls straight through.
vi.mock("@/lib/cache/redis", () => ({ getRedis: () => null }))
vi.mock("@/lib/prisma", () => ({ prisma: {} }))
vi.mock("@/lib/auth-scope", () => ({
  getSession: vi.fn(async () => ({ user: { accountId: "acct_1", role: "OWNER" } })),
}))
vi.mock("@/lib/auth", () => ({ hasOwnerAccess: () => true }))
vi.mock("@/lib/counter/statement", () => ({
  loadStatement: vi.fn(async () => ({ rows: [], grossSales: 0 })),
  rowValues: vi.fn(() => []),
}))

import { getMenuEngineering } from "@/app/actions/forecasts/menu-engineering-actions"
import { getMenuProfitSectionPromises } from "@/lib/counter/adapters/menu-profit"

describe("menu profit · window", () => {
  it("a 30-day range asks for a 30-day window ending on the range's last day", async () => {
    const end = new Date(2026, 8, 30)
    const sections = getMenuProfitSectionPromises({
      range: { start: new Date(2026, 8, 1), end },
      storeId: "holly",
      accountId: "acct_1",
    })
    await sections.headline
    expect(vi.mocked(getMenuEngineering)).toHaveBeenCalledWith({
      storeId: "holly",
      lookbackDays: 29,
      asOf: end,
      withElasticity: false,
    })
  })
})
