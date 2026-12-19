// recipes adapter — the partial-cost scan's missing store filter.
//
// `loadRecipes`'s `partialDays` query — "how many days has this recipe been
// flagged as a partial-cost understatement" — read `DailyCogsItem` with no
// store filter at all, so a recipe shared by name across accounts (or simply
// another account's `DailyCogsItem` rows) could contribute to this account's
// count. `storeIds` was already computed and used by the `sold` query right
// beside it; the partial-cost scan just never received it.

import { describe, it, expect, vi, beforeEach } from "vitest"

vi.mock("@/lib/prisma", () => ({
  prisma: {
    recipe: { findMany: vi.fn(), count: vi.fn() },
    $queryRaw: vi.fn(),
  },
}))
vi.mock("@/lib/account-stores", () => ({ getScopedStores: vi.fn() }))
vi.mock("@/lib/recipe-cost", () => ({ batchRecipeCosts: vi.fn() }))

import { prisma } from "@/lib/prisma"
import { getScopedStores } from "@/lib/account-stores"
import { batchRecipeCosts } from "@/lib/recipe-cost"
import { getRecipesSectionPromises } from "@/lib/counter/adapters/recipes"
import { toQueryBounds } from "@/lib/counter/date-range"

const asMock = (fn: unknown) => fn as ReturnType<typeof vi.fn>

const STORE_IDS = ["store_a", "store_b"]

describe("recipes adapter · partial-cost scan store scope", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    asMock(prisma.recipe.findMany).mockResolvedValue([
      {
        id: "r_burger",
        itemName: "Burger",
        category: "Entree",
        isSellable: true,
        isConfirmed: true,
        createdAt: new Date(2026, 10, 1),
        _count: { ingredients: 3 },
      },
      {
        id: "r_old",
        itemName: "Old fries",
        category: "Side",
        isSellable: true,
        isConfirmed: true,
        createdAt: new Date(2025, 1, 1),
        _count: { ingredients: 1 },
      },
    ])
    asMock(prisma.recipe.count).mockResolvedValue(0)
    asMock(getScopedStores).mockResolvedValue(STORE_IDS.map((id) => ({ id })))
    asMock(batchRecipeCosts).mockResolvedValue(new Map())
    asMock(prisma.$queryRaw).mockResolvedValue([])
  })

  it("passes storeIds into the DailyCogsItem partial-cost scan", async () => {
    const sections = getRecipesSectionPromises({
      storeId: null,
      accountId: "acct_ours",
      range: { start: new Date(0), end: new Date() },
      today: new Date(),
    })
    await sections.headline

    const calls = asMock(prisma.$queryRaw).mock.calls
    const partialCall = calls.find((c) => {
      // A tagged template; `getItemEconomics`' grouped sum (a `Prisma.sql`
      // object, which also names partialCost) is not the scan.
      const strings = c[0] as TemplateStringsArray
      return Array.isArray(strings) && strings.join(" ").includes("partialCost")
    })
    expect(partialCall).toBeDefined()
    const values = partialCall!.slice(1)
    expect(values.some((v) => Array.isArray(v) && v.includes("store_a") && v.includes("store_b"))).toBe(
      true,
    )
  })

  it("skips the $queryRaw call entirely when the account has no scoped stores", async () => {
    asMock(getScopedStores).mockResolvedValue([])

    const sections = getRecipesSectionPromises({
      storeId: null,
      accountId: "acct_ours",
      range: { start: new Date(0), end: new Date() },
      today: new Date(),
    })
    // Should resolve without a runtime error from `= ANY('{}')`, same as the
    // sibling `sold` query's guard.
    const headline = await sections.headline
    expect(headline.status).not.toBe("error")

    // Every $queryRaw call left is one of the OTHER raw queries in this file
    // (there are none here, since `sold` and `partialDays` are the only two
    // and both are guarded) — so no call's template text should mention the
    // partial-cost scan at all.
    const calls = asMock(prisma.$queryRaw).mock.calls
    const partialCall = calls.find((c) => {
      // A tagged template; `getItemEconomics`' grouped sum (a `Prisma.sql`
      // object, which also names partialCost) is not the scan.
      const strings = c[0] as TemplateStringsArray
      return Array.isArray(strings) && strings.join(" ").includes("partialCost")
    })
    expect(partialCall).toBeUndefined()
  })

  it("bounds the partial-cost scan to the page's range and counts distinct days", async () => {
    const range = { start: new Date(2026, 9, 1), end: new Date(2026, 9, 31) }
    const sections = getRecipesSectionPromises({
      storeId: null,
      accountId: "acct_ours",
      range,
      today: new Date(2026, 10, 1),
    })
    await sections.headline

    const partialCall = asMock(prisma.$queryRaw).mock.calls.find(
      (c) => Array.isArray(c[0]) && (c[0] as unknown as TemplateStringsArray).join(" ").includes("partialCost"),
    )
    expect(partialCall).toBeDefined()
    const text = (partialCall![0] as TemplateStringsArray).join("?")
    expect(text).toContain('COUNT(DISTINCT "date")')
    expect(text).toContain('"date" >= ?')
    expect(text).toContain('"date" <= ?')
    const { startDate, endDate } = toQueryBounds(range)
    expect(partialCall!.slice(1)).toContainEqual(startDate)
    expect(partialCall!.slice(1)).toContainEqual(endDate)
  })
})

describe("recipes adapter · added recently", () => {
  it("counts recipes created in the last 30 days off the list read, with no second Recipe query", async () => {
    vi.clearAllMocks()
    asMock(prisma.recipe.findMany).mockResolvedValue([
      { id: "a", itemName: "A", category: "Entree", isSellable: true, isConfirmed: true, createdAt: new Date(2026, 10, 20), _count: { ingredients: 1 } },
      { id: "b", itemName: "B", category: "Entree", isSellable: true, isConfirmed: true, createdAt: new Date(2026, 8, 1), _count: { ingredients: 1 } },
    ])
    asMock(getScopedStores).mockResolvedValue([])
    asMock(batchRecipeCosts).mockResolvedValue(new Map())
    asMock(prisma.$queryRaw).mockResolvedValue([])
    const sections = getRecipesSectionPromises({
      storeId: null,
      accountId: "acct_ours",
      range: { start: new Date(2026, 10, 1), end: new Date(2026, 10, 30) },
      today: new Date(2026, 10, 30),
    })
    await sections.headline
    expect(asMock(prisma.recipe.findMany)).toHaveBeenCalledTimes(1)
    expect(asMock(prisma.recipe.count)).not.toHaveBeenCalled()
    const strip = JSON.stringify(await sections.headline)
    expect(strip).toContain("1 added in 30 days")
  })
})
