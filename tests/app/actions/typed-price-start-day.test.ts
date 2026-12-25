// `costUpdatedAt` is the day a typed price starts from. Locking or saving the
// same typed price again must not move it.

import { describe, it, expect, vi, beforeEach } from "vitest"

vi.mock("@/lib/prisma", () => ({
  prisma: { canonicalIngredient: { findFirst: vi.fn(), update: vi.fn() } },
}))
vi.mock("@/lib/auth-scope", () => ({ getAuthScope: vi.fn(async () => ({ accountId: "a", ownerId: "o", userId: "u" })) }))
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn(), updateTag: vi.fn() }))

import { prisma } from "@/lib/prisma"
import { updateCanonicalCost } from "@/app/actions/canonical-ingredient-actions"

const stored = (costSource: string) =>
  vi.mocked(prisma.canonicalIngredient.findFirst).mockResolvedValue({
    id: "c", recipeUnit: "lb", costPerRecipeUnit: 5, costSource,
  } as never)
const written = () => vi.mocked(prisma.canonicalIngredient.update).mock.calls[0][0].data

beforeEach(() => vi.clearAllMocks())

describe("the day a typed price starts from", () => {
  it("stays put when the same typed price is locked", async () => {
    stored("manual")
    await updateCanonicalCost({ canonicalIngredientId: "c", recipeUnit: "lb", costPerRecipeUnit: 5, costLocked: true })
    expect(written()).not.toHaveProperty("costUpdatedAt")
    expect(written().costLocked).toBe(true)
  })

  it("moves on a new price, and starts when a bill's price is confirmed by hand", async () => {
    stored("manual")
    await updateCanonicalCost({ canonicalIngredientId: "c", recipeUnit: "lb", costPerRecipeUnit: 5.01 })
    expect(written()).toHaveProperty("costUpdatedAt")
    vi.clearAllMocks()
    stored("invoice")
    await updateCanonicalCost({ canonicalIngredientId: "c", recipeUnit: "lb", costPerRecipeUnit: 5, costLocked: true })
    expect(written()).toMatchObject({ costSource: "manual", costUpdatedAt: expect.any(Date) })
  })
})
