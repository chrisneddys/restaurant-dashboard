// What crew type in a check's conversation is read once for "we're out of…",
// after the reply has gone out. A photo on its own has no words to read.

import { beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("next/server", async (orig) => ({ ...(await orig<typeof import("next/server")>()), after: vi.fn() }))
vi.mock("@/lib/rate-limit", () => ({ rateLimit: vi.fn(async () => null) }))
vi.mock("@/lib/checks/crew", () => ({ findStoreByCode: vi.fn(async () => ({ id: "st_1", accountId: "acc_1", name: "Hollywood" })) }))
vi.mock("@/lib/checks/marks", () => ({ crewFromPass: vi.fn() }))
vi.mock("@/lib/checks/message-photo", () => ({ takeMessagePhoto: vi.fn(async () => ({ ok: true, photo: null })) }))
vi.mock("@/lib/checks/sections", () => ({ loadSections: vi.fn(async () => [{ items: [{ id: "i1", en: "Restock line", es: "Reponer" }] }]) }))
vi.mock("@/lib/checks/supply-note", () => ({ noteSupplyFromCrew: vi.fn() }))
vi.mock("@/lib/checks/messages", () => ({
  crewReader: (id: string) => `c:${id}`,
  loadCrewChat: vi.fn(),
  markChatRead: vi.fn(),
  saveCheckMessage: vi.fn(async (m: { id: string }) => ({ message: { id: m.id }, translate: vi.fn() })),
}))

import { after, NextRequest } from "next/server"
import { crewFromPass } from "@/lib/checks/marks"
import { newMessageId } from "@/lib/checks/message-types"
import { saveCheckMessage } from "@/lib/checks/messages"
import { noteSupplyFromCrew } from "@/lib/checks/supply-note"
import { POST } from "@/app/api/checks/[code]/messages/route"

const m = (fn: unknown) => fn as ReturnType<typeof vi.fn>
const post = (fields: Record<string, string | File>) => {
  const body = new FormData()
  for (const [k, v] of Object.entries(fields)) body.set(k, v)
  return POST(new NextRequest("http://x/api/checks/abc/messages", { method: "POST", body }), { params: Promise.resolve({ code: "abc" }) })
}
const runAfter = () => Promise.all(m(after).mock.calls.map((c) => c[0]()))

beforeEach(() => {
  vi.clearAllMocks()
  m(crewFromPass).mockResolvedValue({ id: "c1", name: "Jose R.", kind: "EVENING", day: "2026-12-24" })
})

describe("the crew's messages route", () => {
  it("reads a message for supplies once the reply is out", async () => {
    const id = newMessageId()
    expect((await post({ id, text: "We're out of gloves", itemId: "i1" })).status).toBe(200)
    expect(noteSupplyFromCrew).not.toHaveBeenCalled()
    await runAfter()
    expect(m(noteSupplyFromCrew).mock.calls).toEqual([[
      expect.objectContaining({
        store: expect.objectContaining({ id: "st_1", accountId: "acc_1" }),
        crewName: "Jose R.", text: "We're out of gloves", task: "Restock line", kind: "EVENING", day: "2026-12-24", sourceId: `message:${id}`,
      }),
    ]])
  })

  it("reads nothing when only a photo is sent", async () => {
    expect((await post({ id: newMessageId(), photo: new File(["x"], "p.jpg", { type: "image/jpeg" }) })).status).toBe(200)
    await runAfter()
    expect(noteSupplyFromCrew).not.toHaveBeenCalled()
  })

  it("reads nothing without a PIN", async () => {
    m(crewFromPass).mockResolvedValue(null)
    expect((await post({ id: newMessageId(), text: "Out of gloves" })).status).toBe(401)
    expect(saveCheckMessage).not.toHaveBeenCalled()
    expect(after).not.toHaveBeenCalled()
  })
})
