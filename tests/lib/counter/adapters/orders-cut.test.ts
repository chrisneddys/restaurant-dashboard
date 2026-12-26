import { beforeEach, describe, expect, it, vi } from "vitest"

const findFirst = vi.fn()
vi.mock("@/lib/prisma", () => ({ prisma: { jobRun: { findFirst: (a: unknown) => findFirst(a) } } }))
vi.mock("@/lib/account-stores", () => ({ getAccountStoreRows: vi.fn(async () => []) }))

import { loadOrdersCut } from "@/lib/counter/adapters/elapsed-compare"

/** Friday 2026-12-18, 2:30 PM in Los Angeles. */
const now = new Date("2026-12-18T22:30:00Z")
const day = (d: number) => new Date(2026, 11, d)
const ask = (from: number, to: number) =>
  loadOrdersCut({ range: { start: day(from), end: day(to) }, storeId: null, accountId: "acct-A", now })

describe("loadOrdersCut", () => {
  beforeEach(() => {
    findFirst.mockReset()
  })

  it("cuts today at the last good order sync, on the store's clock", async () => {
    findFirst.mockResolvedValue({ startedAt: new Date("2026-12-18T21:05:09Z") })
    expect(await ask(18, 18)).toEqual({ kind: "until", window: { start: day(18), end: day(18) }, time: "13:05:09" })
    expect(findFirst.mock.calls[0][0].where.OR[1]).toEqual({ store: { accountId: "acct-A" } })
  })

  it("leaves a finished day whole, without a read when it is old", async () => {
    findFirst.mockResolvedValue({ startedAt: new Date("2026-12-18T21:05:09Z") })
    expect(await ask(17, 17)).toEqual({ kind: "whole" })
    findFirst.mockClear()
    expect(await ask(1, 7)).toEqual({ kind: "whole" })
    expect(findFirst).not.toHaveBeenCalled()
  })

  it("cuts yesterday too when the late orders are not in yet", async () => {
    findFirst.mockResolvedValue({ startedAt: new Date("2026-12-18T05:00:00Z") })
    expect(await ask(17, 17)).toMatchObject({ kind: "until", time: "21:00:00" })
  })

  it("compares nothing for today when no sync has reached it", async () => {
    findFirst.mockResolvedValue({ startedAt: new Date("2026-12-18T05:00:00Z") })
    expect(await ask(18, 18)).toEqual({ kind: "unknown", today: true })
    findFirst.mockRejectedValue(new Error("db"))
    expect(await ask(18, 18)).toEqual({ kind: "unknown", today: true })
  })
})
