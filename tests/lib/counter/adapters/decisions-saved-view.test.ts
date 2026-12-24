// The Week ahead view is saved in Redis as JSON. The first look loaded it
// fresh; the second read the saved copy, whose dates are text, and "What you
// decided" failed with `toISOString is not a function`.

import { describe, expect, it, vi } from "vitest"

const store = vi.hoisted(() => new Map<string, string>())
vi.mock("@/lib/cache/cached", async (orig) => ({
  ...(await orig<typeof import("@/lib/cache/cached")>()),
  cached: async (key: string, _ttl: number, _tags: string[], load: () => Promise<unknown>) => {
    const hit = store.get(key)
    if (hit !== undefined) return JSON.parse(hit)
    const value = await load()
    store.set(key, JSON.stringify(value))
    return value
  },
}))
vi.mock("@/lib/cache/closed-range", async (orig) => ({
  ...(await orig<typeof import("@/lib/cache/closed-range")>()),
  decisionsVersion: async () => "1",
}))
vi.mock("@/lib/prisma", () => ({ prisma: {} }))
const loads = vi.hoisted(() => ({ n: 0 }))
vi.mock("@/app/actions/decisions/get-decisions-view", () => ({
  getDecisionsView: vi.fn(async () => {
    loads.n++
    return {
      ok: true,
      data: {
        decisions: [
          {
            storeId: "s1", storeName: "Hollywood", opportunityType: "PRICE", rawTitle: "Raise fries", title: "Raise fries",
            action: "ACCEPTED", decidedAt: new Date("2026-12-20T18:00:00Z"), impactUsdPerWeek: 40, outcome: null, note: null,
          },
        ],
      },
    }
  }),
}))

import { getDecisionsSectionPromises } from "@/lib/counter/adapters/decisions"

describe("the saved Week ahead view", () => {
  it("draws the decisions ledger the same from the saved copy", async () => {
    const ask = () => getDecisionsSectionPromises({ accountId: "a1", storeId: null } as never).ledger
    const first = await ask()
    const second = await ask()
    expect(loads.n).toBe(1)
    expect(first.status).toBe("ready")
    expect(second).toEqual(first)
  })
})
