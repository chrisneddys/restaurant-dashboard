import { describe, expect, it, vi } from "vitest"

vi.mock("@/lib/prisma", () => ({ prisma: {} }))

import { checkDetails } from "@/lib/otter-orders-sync"

describe("checkDetails (#455)", () => {
  it("fails a run in which every order detail failed, but not over a few old orders", () => {
    const partial = vi.fn()
    expect(() => checkDetails({ detailsFetched: 0, detailsFailed: 40 }, partial)).toThrow(/all 40 requests failed/)
    checkDetails({ detailsFetched: 0, detailsFailed: 2 }, partial)
    checkDetails({ detailsFetched: 90, detailsFailed: 0 }, partial)
    expect(partial).not.toHaveBeenCalled()
  })

  it("says so when many failed and some loaded", () => {
    const partial = vi.fn()
    checkDetails({ detailsFetched: 60, detailsFailed: 20 }, partial)
    expect(partial).toHaveBeenCalledWith("20 of 80 order details failed")
  })
})
