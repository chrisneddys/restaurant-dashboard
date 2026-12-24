import { beforeEach, describe, expect, it, vi } from "vitest"

/** "Ask for a photo" on the Checks report: owners only, only a task on a store in their own account. */

const m = vi.hoisted(() => ({ session: null as unknown, store: null as unknown, updateMany: vi.fn(), findStore: vi.fn(), bump: vi.fn(async () => {}) }))
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }))
vi.mock("next-auth", () => ({ getServerSession: async () => m.session }))
vi.mock("@/lib/auth", () => ({ authOptions: {}, hasOwnerAccess: (r: string) => r === "OWNER" || r === "DEVELOPER" }))
vi.mock("@/lib/checks/state-gate", () => ({ bumpChecksGen: m.bump }))
vi.mock("@/lib/prisma", () => ({ prisma: { store: { findFirst: m.findStore }, checkItem: { updateMany: m.updateMany } } }))

import { setTaskPhoto } from "@/lib/counter/actions/checks-report"

const owner = { user: { id: "u", accountId: "acc", role: "OWNER" } }
const input = { storeId: "hw", itemId: "i1", on: true }

beforeEach(() => {
  vi.clearAllMocks()
  m.session = owner
  m.findStore.mockResolvedValue({ id: "hw", name: "Hollywood" })
  m.updateMany.mockResolvedValue({ count: 1 })
})

describe("setTaskPhoto", () => {
  it("writes only a task on that store's checklist in the caller's account, and tells the crew phones", async () => {
    expect(await setTaskPhoto(input)).toEqual({ ok: true })
    expect(m.findStore.mock.calls[0][0].where).toEqual({ id: "hw", accountId: "acc" })
    expect(m.updateMany).toHaveBeenCalledWith({
      where: { id: "i1", section: { template: { storeId: "hw", store: { accountId: "acc" } } } },
      data: { photoRequired: true },
    })
    expect(m.bump).toHaveBeenCalledOnce()
  })

  it.each([
    ["signed out", null, "Unauthorized"],
    ["a manager", { user: { id: "u", accountId: "acc", role: "MANAGER" } }, "Forbidden"],
  ])("refuses %s", async (_, session, error) => {
    m.session = session
    expect(await setTaskPhoto(input)).toEqual({ ok: false, error })
    expect(m.updateMany).not.toHaveBeenCalled()
  })

  it("refuses another account's store, and says when the task is gone", async () => {
    m.findStore.mockResolvedValueOnce(null)
    expect(await setTaskPhoto(input)).toEqual({ ok: false, error: "Store not found" })
    expect(m.updateMany).not.toHaveBeenCalled()
    m.updateMany.mockResolvedValueOnce({ count: 0 })
    expect(await setTaskPhoto(input)).toEqual({ ok: false, error: "That task is no longer on the checklist." })
    expect(m.bump).not.toHaveBeenCalled()
  })
})
