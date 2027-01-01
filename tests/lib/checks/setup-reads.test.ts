// A page load that finds every store already set up reads the stores once,
// not once more per store (`ensureCheckSetup`).
import { describe, it, expect, vi, beforeEach } from "vitest"

vi.mock("@/lib/prisma", () => ({
  prisma: {
    store: { findUnique: vi.fn(), findMany: vi.fn(), updateMany: vi.fn() },
    checkTemplate: { findMany: vi.fn(), findUnique: vi.fn(), create: vi.fn() },
    checkSubmission: { findMany: vi.fn() },
    checkClosure: { findMany: vi.fn() },
    checkStart: { findMany: vi.fn() },
    checkMark: { findMany: vi.fn() },
    checkPause: { findMany: vi.fn() },
    checkMessage: { findMany: vi.fn(async () => []) },
    notBuying: { findMany: async (): Promise<unknown[]> => [] },
    checkRepeat: { findMany: vi.fn(async () => []) },
    account: { findUnique: vi.fn() },
  },
}))

import { prisma } from "@/lib/prisma"
import { DEFAULT_TEMPLATES } from "@/lib/checks/defaults"
import { loadCheckGrid } from "@/lib/checks/data"

const m = (fn: unknown) => fn as ReturnType<typeof vi.fn>

beforeEach(() => {
  vi.clearAllMocks()
  for (const k of ["checkTemplate", "checkSubmission", "checkClosure", "checkStart", "checkMark", "checkPause"] as const) {
    m(prisma[k].findMany).mockResolvedValue([])
  }
})

describe("loadCheckGrid", () => {
  it("makes one Store read and one template read for three set-up stores, scoped to the account", async () => {
    const ids = ["a", "b", "c"]
    m(prisma.store.findMany).mockResolvedValue(ids.map((id) => ({ id, name: id, isActive: true, lifecycleStage: "ready", checkCode: `${id}-1` })))
    m(prisma.checkTemplate.findMany).mockResolvedValue(
      ids.flatMap((id) => DEFAULT_TEMPLATES.map((t) => ({ id: `${id}${t.kind}`, storeId: id, kind: t.kind, sections: [] }))),
    )
    const grid = await loadCheckGrid({ accountId: "acct", fromDay: "2026-12-01", toDay: "2026-12-02", now: new Date("2026-12-02T20:00:00Z"), autoClose: false })
    expect(grid).toHaveLength(3)
    expect(m(prisma.store.findMany)).toHaveBeenCalledTimes(1)
    expect(m(prisma.store.findMany).mock.calls[0][0].where.accountId).toBe("acct")
    expect(m(prisma.store.findUnique)).not.toHaveBeenCalled()
    expect(m(prisma.checkTemplate.findMany)).toHaveBeenCalledTimes(1)
  })
})
