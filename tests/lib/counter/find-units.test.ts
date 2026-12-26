import { describe, expect, it, vi } from "vitest"

const none = vi.hoisted(() => async () => [])
vi.mock("@/lib/prisma", () => ({
  prisma: {
    invoice: { groupBy: none, findMany: none },
    crewMember: { findMany: none },
    otterOrder: { findMany: none },
    countItem: { findMany: none },
    otterMenuItem: { groupBy: none },
    recipe: { findMany: none },
    canonicalIngredient: {
      findMany: async () => [{ id: "c", name: "Coke Mexican", category: "Drinks", recipeUnit: "ml", costPerRecipeUnit: 39.43 / 12000 }],
    },
  },
}))
import { findRecords } from "@/lib/counter/adapters/find"

describe("search", () => {
  it("prices a drink by the bottle, not the ml", async () => {
    const [items] = await findRecords("acc", "coke")
    expect(items.rows[0].end).toBe("$1.64 a bottle")
  })
})
