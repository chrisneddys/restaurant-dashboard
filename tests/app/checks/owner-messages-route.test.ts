// The owner's messages route. Pinned: every read and write is filtered by the
// caller's account, another account's store is refused before anything is
// written, and a resend keeps the id it was given.

import { beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("next/server", async (orig) => ({ ...(await orig<typeof import("next/server")>()), after: vi.fn() }))
vi.mock("next-auth", () => ({ getServerSession: vi.fn() }))
vi.mock("@/lib/auth", () => ({ authOptions: {}, hasOwnerAccess: (r: string) => r === "OWNER" || r === "DEVELOPER" }))
vi.mock("@/lib/account-stores", () => ({ getAccountStores: vi.fn() }))
vi.mock("@/lib/rate-limit", () => ({ rateLimit: vi.fn(async () => null), RATE_LIMIT_TIERS: {} }))
vi.mock("@/lib/checks/message-photo", () => ({ takeMessagePhoto: vi.fn(async () => ({ ok: true, photo: null })) }))
vi.mock("@/lib/checks/sections", () => ({ loadSections: vi.fn(async () => []) }))
vi.mock("@/lib/checks/messages", () => ({
  chatChanged: vi.fn(),
  loadOwnerChats: vi.fn(async () => []),
  markChatRead: vi.fn(),
  nextCheckDay: vi.fn(async () => "2026-12-24"),
  ownerReader: (id: string) => `u:${id}`,
  saveCheckMessage: vi.fn(async (m: { id: string }) => ({ message: { id: m.id }, translate: vi.fn() })),
}))
vi.mock("@/lib/prisma", () => ({ prisma: { checkMark: { findFirst: vi.fn() }, checkMessage: { updateMany: vi.fn() } } }))

import { NextRequest } from "next/server"
import { getServerSession } from "next-auth"
import { getAccountStores } from "@/lib/account-stores"
import { loadOwnerChats, markChatRead, saveCheckMessage } from "@/lib/checks/messages"
import { isMessageId, newMessageId } from "@/lib/checks/message-types"
import { prisma } from "@/lib/prisma"
import { DELETE, GET, POST, PUT } from "@/app/api/checks/messages/route"

const m = (fn: unknown) => fn as ReturnType<typeof vi.fn>
const url = "http://x/api/checks/messages"
const post = (fields: Record<string, string>) => {
  const body = new FormData()
  for (const [k, v] of Object.entries(fields)) body.set(k, v)
  return POST(new NextRequest(url, { method: "POST", body }))
}

beforeEach(() => {
  vi.clearAllMocks()
  m(getServerSession).mockResolvedValue({ user: { id: "u1", name: "Vardan V", role: "OWNER", accountId: "acc_1" } })
  m(getAccountStores).mockResolvedValue([{ id: "st_1" }, { id: "st_2" }, { id: "st_new", lifecycleStage: "pre_open" }])
  m(prisma.checkMark.findFirst).mockResolvedValue(null)
  m(prisma.checkMessage.updateMany).mockResolvedValue({ count: 1 })
})

describe("the owner's messages route", () => {
  it("reads only the account's stores", async () => {
    await GET(new NextRequest(url))
    expect(getAccountStores).toHaveBeenCalledWith("acc_1")
    expect(m(loadOwnerChats).mock.calls[0][0]).toMatchObject({ accountId: "acc_1", userId: "u1", storeIds: ["st_1", "st_2", "st_new"] })
  })

  it("refuses another account's store and writes nothing", async () => {
    expect((await post({ id: newMessageId(), storeId: "theirs", kind: "EVENING", text: "Hi" })).status).toBe(404)
    expect((await PUT(new NextRequest(url, { method: "PUT", body: JSON.stringify({ storeId: "theirs", kind: "EVENING", seenTo: 5 }) }))).status).toBe(404)
    expect(saveCheckMessage).not.toHaveBeenCalled()
    expect(markChatRead).not.toHaveBeenCalled()
  })

  it("saves under the id it was sent with, for the caller's account", async () => {
    const id = newMessageId()
    expect((await post({ id, storeId: "st_1", kind: "EVENING", text: "Hi" })).status).toBe(200)
    expect(m(saveCheckMessage).mock.calls[0][0]).toMatchObject({ id, store: { id: "st_1", accountId: "acc_1" }, from: { owner: true, userId: "u1" } })
  })

  it("sends to every store that is open", async () => {
    await post({ id: newMessageId(), storeId: "st_1", kind: "EVENING", text: "Hi", everyStore: "1" })
    expect(m(saveCheckMessage).mock.calls.map((c) => c[0].store.id)).toEqual(["st_1", "st_2"])
  })

  it("sends the same ids again on a retry, so no store gets it twice", async () => {
    const fields = { id: newMessageId(), storeId: "st_1", kind: "EVENING", text: "Hi", extra: "1", everyStore: "1" }
    await post(fields)
    await post(fields)
    const ids = m(saveCheckMessage).mock.calls.map((c) => c[0].id as string)
    expect(ids.slice(2)).toEqual(ids.slice(0, 2))
    expect(ids[1]).not.toBe(ids[0])
    expect(ids.every(isMessageId)).toBe(true)
  })

  it("takes back only the caller's own message in the caller's account", async () => {
    await DELETE(new NextRequest(`${url}?id=abc`, { method: "DELETE" }))
    expect(m(prisma.checkMessage.updateMany).mock.calls[0][0].where).toMatchObject({ id: "abc", fromOwner: true, userId: "u1", store: { accountId: "acc_1" } })
    expect(m(prisma.checkMark.findFirst).mock.calls[0][0].where).toMatchObject({ store: { accountId: "acc_1" } })
  })

  it("is for owners", async () => {
    m(getServerSession).mockResolvedValue({ user: { id: "u2", role: "CREW", accountId: "acc_1" } })
    expect((await GET(new NextRequest(url))).status).toBe(403)
  })
})
