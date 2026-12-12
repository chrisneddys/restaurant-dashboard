/**
 * `bumpAfterCommit` (src/lib/otter-orders-sync.ts): the scripts that sync
 * Otter orders (sync-otter-orders, drain-otter-order-details, backfill-orders)
 * move the saved-figure generation once more AFTER their detail transactions
 * have committed. The Prisma write hook bumps inside each transaction, before
 * COMMIT, and a script has no `after()` to bump again.
 */
import { beforeEach, describe, expect, it, vi } from "vitest"

const events = vi.hoisted(() => [] as string[])

vi.mock("@/lib/cache/closed-range", () => ({
  bumpClosedGeneration: vi.fn(async () => {
    events.push("bump")
  }),
}))
vi.mock("@/lib/otter", () => ({
  queryMetrics: vi.fn(),
  buildCustomerOrdersBody: vi.fn(() => ({})),
  fetchOrderDetails: vi.fn(async (id: string) => ({
    items: [{ skuId: `sku-${id}`, name: "Slider", quantity: 1, price: 5, subItems: [] }],
    details: { customerName: null, fulfillmentMode: null },
  })),
  // Several at once, as the real pool runs them.
  withConcurrency: async <T,>(tasks: Array<() => Promise<T>>) => Promise.all(tasks.map((t) => t())),
}))
vi.mock("@/lib/monitoring/job-run", () => ({
  withJobRun: vi.fn(async (_n: string, _o: unknown, fn: (ctx: { addRows: (n: number) => void }) => unknown) =>
    fn({ addRows: () => {} }),
  ),
  recentSuccessSkip: vi.fn(),
}))
vi.mock("@/lib/prisma", () => {
  const tx = {
    $queryRaw: vi.fn(async () => []),
    otterOrderItem: { deleteMany: vi.fn(async () => ({ count: 0 })), createMany: vi.fn(async () => ({ count: 1 })) },
    otterOrderSubItem: { createMany: vi.fn(async () => ({ count: 0 })) },
    otterOrder: { update: vi.fn(async () => ({})) },
  }
  return {
    prisma: {
      otterOrder: { count: vi.fn(async () => 0), findMany: vi.fn() },
      $transaction: vi.fn(async (fn: (t: typeof tx) => Promise<unknown>) => {
        const out = await fn(tx)
        // Let the other transactions interleave before this one commits.
        await new Promise((r) => setTimeout(r, 1))
        events.push("commit")
        return out
      }),
    },
  }
})

import { prisma } from "@/lib/prisma"
import { bumpClosedGeneration } from "@/lib/cache/closed-range"
import { bumpAfterCommit, runDetailsDrain } from "@/lib/otter-orders-sync"

const asMock = (fn: unknown) => fn as ReturnType<typeof vi.fn>
const drain = () =>
  bumpAfterCommit("test.drain", () => runDetailsDrain("s1", { limit: 10 }), (r) => r.detailsFetched > 0)

beforeEach(() => {
  events.length = 0
  vi.clearAllMocks()
})

describe("bumpAfterCommit", () => {
  it("bumps once, after the last detail transaction has committed", async () => {
    asMock(prisma.otterOrder.findMany).mockResolvedValue(
      ["a", "b", "c"].map((id) => ({ id, otterOrderId: `o-${id}` })),
    )
    const r = await drain()
    expect(r.detailsFetched).toBe(3)
    expect(events).toEqual(["commit", "commit", "commit", "bump"])
  })

  it("does not bump when the run committed nothing", async () => {
    asMock(prisma.otterOrder.findMany).mockResolvedValue([])
    await drain()
    expect(bumpClosedGeneration).not.toHaveBeenCalled()
  })

  it("bumps when the run throws part-way, and rethrows", async () => {
    const boom = new Error("otter down")
    await expect(
      bumpAfterCommit("test", async () => {
        events.push("commit")
        throw boom
      }, () => false),
    ).rejects.toBe(boom)
    expect(events).toEqual(["commit", "bump"])
  })

  it("logs a failed bump and still returns the run's result", async () => {
    asMock(bumpClosedGeneration).mockRejectedValueOnce(new Error("redis down"))
    const err = vi.spyOn(console, "error").mockImplementation(() => {})
    await expect(bumpAfterCommit("test.sync", async () => ({ n: 1 }), () => true)).resolves.toEqual({ n: 1 })
    expect(err).toHaveBeenCalledWith(
      "[test.sync] saved-figure generation bump failed",
      expect.any(Error),
    )
    err.mockRestore()
  })
})
