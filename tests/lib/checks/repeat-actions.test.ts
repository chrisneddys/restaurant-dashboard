// Adding, changing and stopping a repeating task: it starts with the check
// crew are on, each store gets its own copy, and another account's task is
// never touched.

import { beforeEach, describe, expect, it, vi } from "vitest"

const db = vi.hoisted(() => ({
  checkRepeat: { createMany: vi.fn(), findFirst: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
}))
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }))
vi.mock("next/server", () => ({ after: vi.fn() }))
vi.mock("@/lib/prisma", () => ({ prisma: db }))
vi.mock("@/lib/auth", () => ({ authOptions: {}, hasOwnerAccess: () => true }))
vi.mock("@/lib/auth-scope", () => ({
  requireOwnerStore: vi.fn(),
  getSession: vi.fn(async () => ({ user: { id: "u1", accountId: "acc" } })),
}))
vi.mock("@/lib/account-stores", () => ({
  getAccountStores: vi.fn(async () => [
    { id: "a", name: "A", lifecycleStage: "ready" },
    { id: "b", name: "B", lifecycleStage: "ready" },
    { id: "c", name: "C", lifecycleStage: "pre_open" },
  ]),
}))
vi.mock("@/lib/checks/close", () => ({ reopenAfterHoursChange: vi.fn() }))
vi.mock("@/lib/checks/email", () => ({ sendPinEmail: vi.fn() }))
vi.mock("@/lib/checks/state-gate", () => ({ bumpChecksGen: vi.fn() }))
vi.mock("@/lib/checks/messages", () => ({ nextCheckDay: vi.fn(async () => "2026-12-26"), saveCheckMessage: vi.fn() }))

import { requireOwnerStore } from "@/lib/auth-scope"
import { newMessageId } from "@/lib/checks/message-types"
import { addCheckRepeat, changeCheckRepeat, stopCheckRepeat } from "@/lib/counter/actions/checks"

const task = { kind: "EVENING" as const, storeId: "a", text: "Clean hood", photoRequired: false, weekdays: [2], monthDay: null }
const day = (d: string) => new Date(`${d}T00:00:00Z`)

beforeEach(() => vi.clearAllMocks())

describe("addCheckRepeat", () => {
  it("starts with the check crew are on and says the first day", async () => {
    const id = newMessageId()
    expect(await addCheckRepeat({ ...task, id })).toEqual({ ok: true, first: "2026-12-29" })
    const { data, skipDuplicates } = db.checkRepeat.createMany.mock.calls[0][0]
    expect(skipDuplicates).toBe(true)
    expect(data).toMatchObject([{ id, storeId: "a", weekdays: [2], startsOn: day("2026-12-26"), userId: "u1" }])
  })

  it("gives every open store its own copy, with the same ids when sent twice", async () => {
    const id = newMessageId()
    await addCheckRepeat({ ...task, id, everyStore: true })
    await addCheckRepeat({ ...task, id, everyStore: true })
    const [first, second] = db.checkRepeat.createMany.mock.calls.map(([x]) => x.data.map((r: { id: string; storeId: string }) => [r.id, r.storeId]))
    expect(first.map(([, s]: string[]) => s)).toEqual(["a", "b"])
    expect(first[0][0]).not.toBe(first[1][0])
    expect(second).toEqual(first)
  })

  it("refuses no day, both kinds of day, and a store that is not theirs", async () => {
    expect((await addCheckRepeat({ ...task, id: newMessageId(), weekdays: [] })).ok).toBe(false)
    expect((await addCheckRepeat({ ...task, id: newMessageId(), monthDay: 3 })).ok).toBe(false)
    vi.mocked(requireOwnerStore).mockRejectedValueOnce(new Error("Store not found"))
    expect((await addCheckRepeat({ ...task, id: newMessageId() })).ok).toBe(false)
    expect(db.checkRepeat.createMany).not.toHaveBeenCalled()
  })
})

describe("changing and stopping", () => {
  it("looks the task up in the caller's account and writes nothing when it is not there", async () => {
    db.checkRepeat.findFirst.mockResolvedValue(null)
    expect((await changeCheckRepeat({ id: "r1", text: "x", photoRequired: false, weekdays: [1], monthDay: null })).ok).toBe(false)
    expect((await stopCheckRepeat({ id: "r1" })).ok).toBe(false)
    expect(db.checkRepeat.findFirst.mock.calls[0][0].where).toEqual({ id: "r1", store: { accountId: "acc" } })
    expect(db.checkRepeat.update).not.toHaveBeenCalled()
  })

  it("drops the old translation only when the words changed, and stops from the check crew are on", async () => {
    db.checkRepeat.findFirst.mockResolvedValue({ id: "r1", storeId: "a", kind: "EVENING", text: "Clean hood" })
    await changeCheckRepeat({ id: "r1", text: "Clean hood", photoRequired: true, weekdays: [], monthDay: 1 })
    await changeCheckRepeat({ id: "r1", text: "Clean both hoods", photoRequired: true, weekdays: [], monthDay: 1 })
    await stopCheckRepeat({ id: "r1" })
    const [same, reworded, stopped] = db.checkRepeat.update.mock.calls.map(([x]) => x.data)
    expect(same).toEqual({ text: "Clean hood", photoRequired: true, weekdays: [], monthDay: 1 })
    expect(reworded).toMatchObject({ lang: null, translation: null })
    expect(stopped).toEqual({ endsOn: day("2026-12-26") })
  })
})
