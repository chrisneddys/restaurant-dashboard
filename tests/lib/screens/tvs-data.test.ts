import { beforeEach, describe, expect, it, vi } from "vitest"

const { prisma, session, pingTvs } = vi.hoisted(() => ({
  session: { current: { user: { accountId: "acc1", role: "OWNER" } } as unknown },
  pingTvs: vi.fn(async () => {}),
  prisma: {
    screen: { findMany: vi.fn(), findFirst: vi.fn(), update: vi.fn(async (_a: unknown) => ({ id: "s1" })) },
    screenMedia: { findMany: vi.fn(async () => []) },
    screenEvent: { findMany: vi.fn() },
  },
}))
vi.mock("@/lib/prisma", () => ({ prisma }))
vi.mock("@/lib/auth-scope", () => ({ getSession: async () => session.current }))
vi.mock("@/lib/auth", () => ({ hasOwnerAccess: (r: string) => r === "OWNER" }))
vi.mock("@/lib/blob", () => ({ deleteScreenMedia: vi.fn(), checkThumbKey: (k: string) => k }))
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }))
vi.mock("next/headers", () => ({ headers: async () => new Headers() }))
vi.mock("@/lib/account-stores", () => ({ getAccountStores: async () => [{ id: "st1", name: "Main St" }] }))
vi.mock("@/lib/screens/tv-cache", () => ({ seenAt: async () => new Map(), forgetTvs: vi.fn() }))
vi.mock("@/lib/screens/push", () => ({ liveTvs: async () => null, pingTvs, pingAccountTvs: vi.fn() }))

import { loadScreens } from "@/lib/counter/adapters/screens"
import { identifyScreen, updateTvNow } from "@/lib/counter/actions/screens"
import { PLAYER_VERSION } from "@/lib/screens/limits"

const row = (id: string, tokenHash: string, device: string | null) => ({
  id, name: id, storeId: "st1", device, lastSeenAt: null, tokenHash, playlist: null, times: [],
})

beforeEach(() => {
  vi.clearAllMocks()
  session.current = { user: { accountId: "acc1", role: "OWNER" } }
  prisma.screen.findMany.mockResolvedValue([
    row("Left", "aaaaaaaaaaaa1111", "Tizen 7.0 · 1920x1080 · app 3.3.0 · player 6"),
    row("Right", "bbbbbbbbbbbb2222", "Tizen 7.0 · 1920x1080 · app 3.2.1 · player 5"),
    row("Old", "cccccccccccc3333", "Tizen 7.0 · 1920x1080"),
  ])
  prisma.screenEvent.findMany.mockResolvedValue([
    { tv: "aaaaaaaaaaaa", at: new Date("2026-11-30T18:00:00Z"), device: "Tizen 7.0 · 1920x1080 · app 3.3.0 · player 6" },
    { tv: "aaaaaaaaaaaa", at: new Date("2026-11-29T18:00:00Z"), device: "Tizen 7.0 · 1920x1080 · app 3.2.2 · player 5" },
    { tv: "bbbbbbbbbbbb", at: new Date("2026-11-26T18:00:00Z"), device: "Tizen 7.0 · 1920x1080 · app 3.2.1 · player 5" },
  ])
})

describe("what the TVs tab shows", () => {
  it("gives each TV its app and player, and its own update history, newest first", async () => {
    const d = await loadScreens("acc1")
    const left = d.screens.find((s) => s.name === "Left")!
    expect(left).toMatchObject({ app: "3.3.0", player: "6", skipped: null })
    expect(left.history).toEqual([
      { at: "2026-11-30T18:00:00.000Z", app: "3.3.0", player: "6" },
      { at: "2026-11-29T18:00:00.000Z", app: "3.2.2", player: "5" },
    ])
    expect(d.screens.find((s) => s.name === "Old")).toMatchObject({ app: null, player: null, history: [] })
  })

  it("reads update history from this account only", async () => {
    await loadScreens("acc1")
    expect(prisma.screenEvent.findMany.mock.calls[0][0]).toMatchObject({ where: { accountId: "acc1", kind: "updated" } })
  })

  it("the latest player is the deployed one; the latest app is the newest any TV reports", async () => {
    const d = await loadScreens("acc1")
    expect(d.latest).toEqual({ player: PLAYER_VERSION, app: "3.3.0" })
  })
})

describe("update now, and show its name", () => {
  it("tells only that TV to check in now", async () => {
    prisma.screen.findFirst.mockResolvedValue({ id: "s1", tokenHash: "h1" })
    expect(await updateTvNow("s1")).toEqual({ ok: true })
    expect(prisma.screen.findFirst.mock.calls[0][0].where).toMatchObject({ id: "s1", accountId: "acc1" })
    expect(pingTvs).toHaveBeenCalledWith(["h1"])
  })

  it("does nothing for a TV in another account", async () => {
    prisma.screen.findFirst.mockResolvedValue(null)
    expect((await updateTvNow("s9")).ok).toBe(false)
    expect(pingTvs).not.toHaveBeenCalled()
  })

  it("refuses someone who is not an owner", async () => {
    session.current = { user: { accountId: "acc1", role: "STAFF" } }
    expect((await updateTvNow("s1")).ok).toBe(false)
    expect(prisma.screen.findFirst).not.toHaveBeenCalled()
  })

  it("puts one TV's name up on that TV", async () => {
    prisma.screen.findFirst.mockResolvedValue({ id: "s1", tokenHash: "h1" })
    expect(await identifyScreen("s1")).toEqual({ ok: true })
    expect(prisma.screen.update.mock.calls[0][0]).toMatchObject({ where: { id: "s1" }, data: { identifyUntil: expect.any(Date) } })
    expect(pingTvs).toHaveBeenCalledWith(["h1"])
  })
})
