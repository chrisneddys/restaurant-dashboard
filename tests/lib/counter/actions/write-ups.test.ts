import { beforeEach, describe, expect, it, vi } from "vitest"

const m = vi.hoisted(() => ({ session: vi.fn(), create: vi.fn(), updateMany: vi.fn(), deleteMany: vi.fn(), findFirst: vi.fn(), crew: vi.fn(), count: vi.fn(), drop: vi.fn() }))
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }))
vi.mock("@/lib/prisma", () => ({ prisma: { writeUp: { create: m.create, updateMany: m.updateMany, deleteMany: m.deleteMany, findFirst: m.findFirst, count: m.count } } }))
vi.mock("@/lib/blob", () => ({ deleteCheckPhoto: m.drop }))
vi.mock("@/lib/auth", () => ({ hasOwnerAccess: (r: string) => r === "OWNER" || r === "DEVELOPER" }))
vi.mock("@/lib/auth-scope", () => ({ getSession: m.session }))
vi.mock("@/lib/counter/adapters/person-read", () => ({ loadAccountCrew: m.crew, resolvePerson: vi.fn() }))
vi.mock("@/lib/counter/adapters/write-up-read", () => ({ loadKnown: vi.fn(), loadPersonRecord: vi.fn(), readAttachments: () => [] }))

import { deleteWriteUp, saveWriteUp, signWriteUp } from "@/lib/counter/actions/write-ups"

const input = { id: null, crewMemberId: "c1", day: "2026-12-01", reason: "late" as const, details: "Late", step: "verbal" as const, photoKey: null, attachmentIds: [] }

describe("write-up actions", () => {
  beforeEach(() => {
    for (const f of Object.values(m)) f.mockReset()
    m.session.mockResolvedValue({ user: { role: "OWNER", accountId: "acc", name: "V" } })
    m.crew.mockResolvedValue([{ id: "c1", storeId: "s1", harriUserId: 7, name: "Danny Kim" }])
    m.create.mockResolvedValue({ id: "w1" })
    m.updateMany.mockResolvedValue({ count: 1 })
    m.deleteMany.mockResolvedValue({ count: 1 })
    m.count.mockResolvedValue(0)
    m.drop.mockResolvedValue(undefined)
  })

  it("refuses anyone who is not an owner, on every action", async () => {
    m.session.mockResolvedValue({ user: { role: "MANAGER", accountId: "acc" } })
    const all = [await saveWriteUp(input), await signWriteUp({ id: "w1", version: "2026-12-01T10:00:00.000Z", path: "M1 1 L2 2" }), await deleteWriteUp("w1")]
    expect(all.map((r) => r.ok)).toEqual([false, false, false])
    expect(m.create).not.toHaveBeenCalled()
  })

  it("takes the name and store from the crew list, not the browser", async () => {
    expect(await saveWriteUp(input)).toEqual({ ok: true, id: "w1" })
    expect(m.create.mock.calls[0][0].data).toMatchObject({ accountId: "acc", storeId: "s1", personName: "Danny Kim", harriUserId: 7, reportedBy: "V" })
    expect((await saveWriteUp({ ...input, crewMemberId: "theirs" })).ok).toBe(false)
  })

  it("locks a signed one, and only signs or deletes inside the account", async () => {
    m.findFirst.mockResolvedValue({ signedAt: new Date(), attachments: [] })
    expect((await saveWriteUp({ ...input, id: "w1" })).ok).toBe(false)
    await signWriteUp({ id: "w1", version: "2026-12-01T10:00:00.000Z", path: "M1 1 L2 2" })
    expect(m.updateMany.mock.calls[0][0].where).toEqual({ id: "w1", accountId: "acc", signedAt: null, updatedAt: new Date("2026-12-01T10:00:00.000Z") })
    await deleteWriteUp("w1")
    expect(m.deleteMany.mock.calls[0][0].where).toEqual({ id: "w1", accountId: "acc" })
  })

  it("deletes the picture with the write-up, unless another one shows it", async () => {
    const photoKey = "write-ups/acc/11111111-1111-4111-8111-111111111111.jpg"
    m.findFirst.mockResolvedValue({ photoKey })
    await deleteWriteUp("w1")
    expect(m.drop).toHaveBeenCalledExactlyOnceWith(photoKey)
    m.count.mockResolvedValue(1)
    await deleteWriteUp("w2")
    expect(m.drop).toHaveBeenCalledTimes(1)
  })
})
