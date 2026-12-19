// The home page reads finished counts twice (week board, store cards). The
// counter's name must be read once for the render, not once per read, and the
// names on both must be unchanged.
import { beforeEach, describe, expect, it, vi } from "vitest"

const render = vi.hoisted(() => ({ memos: [] as Array<Map<string, unknown>> }))
vi.mock("react", async (orig) => {
  const actual = await orig<typeof import("react")>()
  return {
    ...actual,
    cache: <A extends unknown[], R>(fn: (...a: A) => R) => {
      const memo = new Map<string, unknown>()
      render.memos.push(memo)
      return (...a: A): R => {
        const key = JSON.stringify(a)
        if (!memo.has(key)) memo.set(key, fn(...a))
        return memo.get(key) as R
      }
    },
  }
})

const calls = vi.hoisted(() => ({ names: [] as string[], where: [] as unknown[] }))
const T = new Date("2026-12-16T18:00:00.000Z")
vi.mock("@/lib/prisma", () => ({
  prisma: {
    stockCount: {
      findMany: vi.fn(async (a: { where: { status: string } }) =>
        a.where.status === "COMPLETED"
          ? [
              { id: "c1", storeId: "s1", countedAt: T, startedAt: T, completedAt: T, countedByCrewMemberId: "cm1", countedByUserId: "u1", lines: [] },
              { id: "c2", storeId: "s2", countedAt: T, startedAt: T, completedAt: T, countedByCrewMemberId: null, countedByUserId: "u1", lines: [] },
            ]
          : [],
      ),
    },
    stockCountLine: { groupBy: vi.fn(async () => []) },
    crewMember: {
      findMany: vi.fn(async (a: unknown) => {
        calls.names.push("crew")
        calls.where.push(a)
        return [{ id: "cm1", firstName: "Ana", lastName: "Ruiz" }]
      }),
    },
    user: {
      findMany: vi.fn(async (a: unknown) => {
        calls.names.push("user")
        calls.where.push(a)
        return [{ id: "u1", name: "Chris" }]
      }),
    },
  },
}))

import { countedByNames } from "@/lib/counter/adapters/inventory-home"
import { loadFinished } from "@/lib/counter/adapters/inventory-plain"

beforeEach(() => {
  for (const m of render.memos) m.clear()
  calls.names.length = 0
  calls.where.length = 0
})

describe("who counted, read once per render", () => {
  it("is one crew read and one user read however many callers ask, all inside the account", async () => {
    const now = T.getTime() + 3600_000
    const [a, b] = await Promise.all([countedByNames("acct"), countedByNames("acct")])
    await loadFinished("acct", now)
    expect(a).toBe(b)
    expect(calls.names.sort()).toEqual(["crew", "user"])
    expect(calls.where).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ where: { store: { accountId: "acct" } } }),
        expect.objectContaining({ where: { accountId: "acct" } }),
      ]),
    )
  })

  it("names the crew member, else the user, as before", async () => {
    const rows = await loadFinished("acct", T.getTime() + 3600_000)
    expect(rows.map((r) => [r.id, r.by]).sort()).toEqual([["c1", "Ana Ruiz"], ["c2", "Chris"]])
  })
})
