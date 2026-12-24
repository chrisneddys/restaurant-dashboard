// Marking stores closed for a day ahead (#517): every store is checked against
// the owner's account first, one bulk write, and a far-off or broken date is refused.

import { beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }))
vi.mock("@/lib/checks/close", () => ({ reopenAfterHoursChange: vi.fn(async () => 0) }))
vi.mock("next-auth", () => ({ getServerSession: vi.fn() }))
vi.mock("@/lib/auth", () => ({ authOptions: {}, hasOwnerAccess: () => true }))
vi.mock("@/lib/auth-scope", () => ({ requireOwnerStore: vi.fn() }))
vi.mock("@/lib/checks/email", () => ({ sendPinEmail: vi.fn() }))
vi.mock("@/lib/prisma", () => ({
  prisma: {
    checkClosure: { createMany: vi.fn(async () => ({ count: 2 })), deleteMany: vi.fn(async () => ({ count: 1 })) },
    alert: { updateMany: vi.fn(async () => ({ count: 0 })) },
  },
}))

import { prisma } from "@/lib/prisma"
import { requireOwnerStore } from "@/lib/auth-scope"
import { setStoresClosed } from "@/lib/counter/actions/checks"
import { addDays, todayLA } from "@/lib/checks/time"

const ahead = addDays(todayLA(new Date()), 7)

beforeEach(() => vi.clearAllMocks())

describe("setStoresClosed", () => {
  it("closes several stores for one day in one write", async () => {
    expect(await setStoresClosed({ storeIds: ["a", "b", "a"], day: ahead, closed: true })).toMatchObject({ ok: true })
    const businessDate = new Date(`${ahead}T00:00:00Z`)
    expect(prisma.checkClosure.createMany).toHaveBeenCalledExactlyOnceWith({
      data: [{ storeId: "a", businessDate }, { storeId: "b", businessDate }],
      skipDuplicates: true,
    })
  })

  it("opens a day again", async () => {
    await setStoresClosed({ storeIds: ["a"], day: ahead, closed: false })
    expect(prisma.checkClosure.deleteMany).toHaveBeenCalledOnce()
    expect(prisma.checkClosure.createMany).not.toHaveBeenCalled()
  })

  it("writes nothing when one store is not the owner's", async () => {
    vi.mocked(requireOwnerStore).mockImplementation(async (id: string) => {
      if (id === "other") throw new Error("Store not found")
      return undefined as never
    })
    expect((await setStoresClosed({ storeIds: ["a", "other"], day: ahead, closed: true })).ok).toBe(false)
    expect(prisma.checkClosure.createMany).not.toHaveBeenCalled()
  })

  it("refuses a broken date, one over a year off, and no store", async () => {
    vi.mocked(requireOwnerStore).mockReset()
    for (const input of [
      { storeIds: ["a"], day: "2026-13-45" },
      { storeIds: ["a"], day: "tomorrow" },
      { storeIds: ["a"], day: addDays(todayLA(new Date()), 400) },
      { storeIds: [], day: ahead },
    ])
      expect((await setStoresClosed({ ...input, closed: true })).ok).toBe(false)
    expect(prisma.checkClosure.createMany).not.toHaveBeenCalled()
  })
})
