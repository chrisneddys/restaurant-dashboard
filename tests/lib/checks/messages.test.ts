// What a sent message does and does not do. Sending is not reading; a resend is
// saved once but still announced and translated; a message goes to the check
// that is on now or next.

import { beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@/lib/prisma", () => ({
  prisma: {
    checkMessage: { create: vi.fn(), findMany: vi.fn(), findFirst: vi.fn(), update: vi.fn() },
    checkMessageRead: { findMany: vi.fn(), updateMany: vi.fn(), createMany: vi.fn() },
  },
}))
vi.mock("@/lib/checks/state-gate", async (orig) => ({ ...(await orig<object>()), bumpChecksGen: vi.fn() }))
vi.mock("@/lib/checks/translate-message", () => ({ translateCheckMessage: vi.fn(async () => ({ lang: "en", translation: "Hola" })) }))

import { Prisma } from "@/generated/prisma/client"
import { checkDayFor, loadChatPulse, saveCheckMessage } from "@/lib/checks/messages"
import { newMessageId } from "@/lib/checks/message-types"
import { bumpChecksGen } from "@/lib/checks/state-gate"
import type { CheckWindow } from "@/lib/checks/time"
import { prisma } from "@/lib/prisma"

const m = (fn: unknown) => fn as ReturnType<typeof vi.fn>
const id = newMessageId()
const row = (over = {}) => ({
  id, storeId: "st_1", kind: "EVENING", businessDate: new Date("2026-12-24T00:00:00Z"), fromOwner: true, userId: "u1", crewMemberId: null,
  authorName: "Vardan V.", text: "Hi", lang: null, translation: null, itemId: null, itemText: null, itemTextEs: null, extra: false,
  photoRequired: false, photoKey: null, photoPurgedAt: null, createdAt: new Date("2026-12-25T01:00:00Z"), ...over,
})
const send = () =>
  saveCheckMessage({
    id, store: { id: "st_1", accountId: "acc_1" }, kind: "EVENING", day: "2026-12-24", from: { owner: true, userId: "u1", name: "Vardan V." }, text: "Hi",
  })
const taken = () => new Prisma.PrismaClientKnownRequestError("taken", { code: "P2002", clientVersion: "7" })

beforeEach(() => vi.clearAllMocks())

describe("sending a message", () => {
  it("does not mark the conversation read", async () => {
    m(prisma.checkMessage.create).mockResolvedValue(row())
    await send()
    expect(prisma.checkMessageRead.updateMany).not.toHaveBeenCalled()
    expect(prisma.checkMessageRead.createMany).not.toHaveBeenCalled()
  })

  it("announces and translates one whose first try stopped half way", async () => {
    m(prisma.checkMessage.create).mockRejectedValue(taken())
    m(prisma.checkMessage.findFirst).mockResolvedValue(row())
    const r = await send()
    expect(r.message.id).toBe(id)
    expect(bumpChecksGen).toHaveBeenCalled()
    await r.translate()
    expect(prisma.checkMessage.update).toHaveBeenCalledTimes(1)
  })

  it("never shows someone else's message for a taken id", async () => {
    m(prisma.checkMessage.create).mockRejectedValue(taken())
    m(prisma.checkMessage.findFirst).mockResolvedValue(row({ userId: "u2" }))
    await expect(send()).rejects.toThrow()
  })
})

describe("the check a message is for", () => {
  // 5 pm on Dec 24. Opens 5 pm, sent from 1 am, due 2 am.
  const now = new Date("2026-12-25T01:00:00Z")
  const tpl: CheckWindow = {
    opensAtMin: 17 * 60, submitFromMin: 25 * 60, dueAtMin: 26 * 60, dueByWeekday: [], graceMin: 60,
    thanksgivingOff: false, thanksgivingOpensMin: null, thanksgivingDueMin: null,
  }
  it("is today's while it can still be done, the next one once it is sent", () => {
    expect(checkDayFor(tpl, new Set(), now)).toBe("2026-12-24")
    expect(checkDayFor(tpl, new Set(["2026-12-24"]), now)).toBe("2026-12-25")
    expect(checkDayFor(tpl, new Set(["2026-12-24", "2026-12-25"]), now)).toBe("2026-12-26")
  })
})

describe("what is new before the PIN", () => {
  it("counts only the owner's unread messages for the check day on now or later", async () => {
    const at = (id: string, day: string) => ({
      id, kind: "MORNING", businessDate: new Date(`${day}T00:00:00Z`), fromOwner: true,
      createdAt: new Date("2026-12-24T23:27:00Z"), deletedAt: null, translation: null, photoPurgedAt: null,
    })
    m(prisma.checkMessage.findMany).mockResolvedValue([at("a", "2026-12-24"), at("b", "2026-12-26")])
    m(prisma.checkMessageRead.findMany).mockResolvedValue([])
    const now = new Date("2026-12-26T20:00:00Z")
    expect((await loadChatPulse({ id: "s1", accountId: "a1" }, now, { MORNING: "2026-12-26" })).MORNING.fresh).toBe(1)
    expect((await loadChatPulse({ id: "s1", accountId: "a1" }, now, { MORNING: "2026-12-24" })).MORNING.fresh).toBe(2)
  })
})
