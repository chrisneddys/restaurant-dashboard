import { beforeEach, describe, expect, it, vi } from "vitest"

const { prisma, push } = vi.hoisted(() => ({
  push: { pingTvs: vi.fn(async () => {}), pingAccountTvs: vi.fn(async () => {}) },
  prisma: {
    screen: { findFirst: vi.fn(), updateMany: vi.fn(), findUnique: vi.fn(), create: vi.fn(), update: vi.fn() },
    screenTime: { findFirst: vi.fn(), updateMany: vi.fn(), create: vi.fn(), delete: vi.fn() },
    screenPlaylist: { deleteMany: vi.fn() },
    screenPairing: { findUnique: vi.fn(), delete: vi.fn() },
    store: { findFirst: vi.fn(async () => ({ id: "s1" })) },
    $transaction: vi.fn(async (f: unknown) => (typeof f === "function" ? (f as (t: unknown) => unknown)(prisma) : f)),
  },
}))
vi.mock("@/lib/prisma", () => ({ prisma }))
vi.mock("@/lib/screens/push", () => push)
vi.mock("@/lib/screens/events", () => ({ recordScreenEvent: vi.fn(async () => {}) }))
vi.mock("@/lib/rate-limit", () => ({ rateLimitKey: vi.fn(async () => null) }))
vi.mock("@/lib/auth-scope", () => ({ getSession: async () => ({ user: { accountId: "acc1", role: "OWNER", id: "u1" } }) }))
vi.mock("@/lib/auth", () => ({ hasOwnerAccess: (r: string) => r === "OWNER" }))
vi.mock("@/lib/blob", () => ({ deleteScreenMedia: vi.fn(), checkThumbKey: (k: string) => k, screenFhdKey: (k: string) => k }))
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }))
vi.mock("next/headers", () => ({ headers: async () => new Headers() }))

import { addTime, claimScreen, removeTime, updateScreen, updateTime } from "@/lib/counter/actions/screens"

const w = { name: "Lunch", days: 127, start: 660, end: 900 }
const onlyTv = (h: string) => {
  expect(push.pingTvs).toHaveBeenCalledWith([h])
  expect(push.pingAccountTvs).not.toHaveBeenCalled()
}
const everyTv = () => {
  expect(push.pingAccountTvs).toHaveBeenCalledWith("acc1")
  expect(push.pingTvs).not.toHaveBeenCalled()
}

beforeEach(() => vi.clearAllMocks())

describe("an edit that reaches one screen tells only that TV", () => {
  it("renaming or moving a screen", async () => {
    prisma.screen.updateMany.mockResolvedValue({ count: 1 })
    prisma.screen.findFirst.mockResolvedValue({ tokenHash: "h1" })
    expect(await updateScreen({ screenId: "a", name: "Left", storeId: "s1" })).toEqual({ ok: true })
    expect(prisma.screen.findFirst.mock.calls[0][0].where).toEqual({ id: "a", accountId: "acc1" })
    onlyTv("h1")
  })

  it("adding, changing and removing a time", async () => {
    prisma.screen.findFirst.mockResolvedValue({ id: "a", tokenHash: "h1", _count: { times: 0 } })
    prisma.screenTime.create.mockResolvedValue({ id: "t1" })
    expect((await addTime({ screenId: "a", ...w })).ok).toBe(true)
    onlyTv("h1")

    vi.clearAllMocks()
    prisma.screenTime.updateMany.mockResolvedValue({ count: 1 })
    prisma.screenTime.findFirst.mockResolvedValue({ screen: { tokenHash: "h1" } })
    expect(await updateTime({ timeId: "t1", ...w })).toEqual({ ok: true })
    expect(prisma.screenTime.findFirst.mock.calls[0][0].where).toEqual({ id: "t1", screen: { accountId: "acc1" } })
    onlyTv("h1")

    vi.clearAllMocks()
    prisma.screenTime.findFirst.mockResolvedValue({ id: "t1", playlistId: "p1", screen: { tokenHash: "h1" } })
    expect(await removeTime("t1")).toEqual({ ok: true })
    onlyTv("h1")
  })

  it("pairing a TV", async () => {
    prisma.screenPairing.findUnique.mockResolvedValue({ code: "123456", tokenHash: "hNew", device: null, expiresAt: new Date(Date.now() + 60_000) })
    prisma.screen.findUnique.mockResolvedValue(null)
    prisma.screen.create.mockResolvedValue({ id: "a" })
    expect((await claimScreen({ code: "123456", name: "Left", storeId: "s1" })).ok).toBe(true)
    onlyTv("hNew")
  })
})

describe("when it can't tell which TV, every TV hears of it, as before", () => {
  it("the screen went away at the same moment", async () => {
    prisma.screen.updateMany.mockResolvedValue({ count: 1 })
    prisma.screen.findFirst.mockResolvedValue(null)
    await updateScreen({ screenId: "a", name: "Left", storeId: "s1" })
    everyTv()

    vi.clearAllMocks()
    prisma.screenTime.updateMany.mockResolvedValue({ count: 1 })
    prisma.screenTime.findFirst.mockResolvedValue(null)
    await updateTime({ timeId: "t1", ...w })
    everyTv()
  })
})
