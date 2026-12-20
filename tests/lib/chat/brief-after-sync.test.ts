/**
 * After a sync changes data, Ask's brief is rebuilt in `after()` for exactly
 * the accounts the sync touched — never another account, and never blocking
 * or failing the sync.
 */
import { beforeEach, describe, expect, it, vi } from "vitest"

const tasks: Array<() => Promise<unknown>> = []
vi.mock("next/server", () => ({ after: (t: () => Promise<unknown>) => void tasks.push(t) }))
const storeFind = vi.fn()
const otterFind = vi.fn()
vi.mock("@/lib/prisma", () => ({
  prisma: {
    store: { findUnique: (...a: unknown[]) => storeFind(...a) },
    otterStore: { findMany: (...a: unknown[]) => otterFind(...a) },
  },
}))
const refresh = vi.fn(async (_ids: readonly string[]) => {})
vi.mock("@/lib/chat/brief/cache", () => ({ refreshBusinessBriefs: (ids: readonly string[]) => refresh(ids) }))

const { refreshBriefsAfterSync } = await import("@/lib/chat/brief/after-sync")

async function runAll() {
  while (tasks.length) await tasks.shift()!()
}

beforeEach(() => {
  vi.clearAllMocks()
  tasks.length = 0
})

describe("refreshBriefsAfterSync", () => {
  it("rebuilds the caller's own account and reads nothing else", async () => {
    refreshBriefsAfterSync({ accountId: "acct-A" })
    expect(refresh).not.toHaveBeenCalled() // deferred to after()
    await runAll()
    expect(refresh).toHaveBeenCalledWith(["acct-A"])
    expect(otterFind).not.toHaveBeenCalled()
  })

  it("a per-store cron rebuilds that store's account", async () => {
    storeFind.mockResolvedValue({ accountId: "acct-B" })
    refreshBriefsAfterSync({ accountId: null, storeId: "s1" })
    await runAll()
    expect(storeFind.mock.calls[0][0]).toMatchObject({ where: { id: "s1" } })
    expect(refresh).toHaveBeenCalledWith(["acct-B"])
  })

  it("an unscoped cron rebuilds each synced account once", async () => {
    otterFind.mockResolvedValue([
      { store: { accountId: "acct-A" } },
      { store: { accountId: "acct-B" } },
      { store: { accountId: "acct-A" } },
    ])
    refreshBriefsAfterSync({ accountId: null })
    await runAll()
    expect(refresh).toHaveBeenCalledWith(["acct-A", "acct-B"])
  })

  it("never throws into the sync when the rebuild fails", async () => {
    refresh.mockRejectedValueOnce(new Error("db down"))
    refreshBriefsAfterSync({ accountId: "acct-A" })
    await expect(runAll()).resolves.toBeUndefined()
  })
})
