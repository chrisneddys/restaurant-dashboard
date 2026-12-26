// Adding, changing and stopping a repeating task: it starts with the check
// crew are on, each store gets its own copy, and another account's task is
// never touched.

import { beforeEach, describe, expect, it, vi } from "vitest"

const db = vi.hoisted(() => ({
  checkRepeat: { createMany: vi.fn(async ({ data }: { data: Array<{ id: string; storeId: string }>; skipDuplicates?: boolean }) => ({ count: data.length })), findFirst: vi.fn(), create: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
  checkMark: { findFirst: vi.fn(async (): Promise<{ done: boolean } | null> => null) },
  $transaction: vi.fn(),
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

  it("takes the words and days of the last send when the first one was already saved", async () => {
    db.checkRepeat.createMany.mockResolvedValueOnce({ count: 0 })
    await addCheckRepeat({ ...task, id: newMessageId(), weekdays: [5] })
    expect(db.checkRepeat.updateMany.mock.calls[0][0]).toMatchObject({ where: { userId: "u1", store: { accountId: "acc" } }, data: { weekdays: [5] } })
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

  const row = { id: "r1", storeId: "a", kind: "EVENING", text: "Limpiar campana", lang: "es", translation: "Clean hood", endsOn: null }
  const monthly = { id: "r1", photoRequired: true, weekdays: [], monthDay: 1 }

  it("keeps the owner's Spanish words when only the days changed", async () => {
    db.checkRepeat.findFirst.mockResolvedValue(row)
    await changeCheckRepeat({ ...monthly, text: "Clean hood" })
    await changeCheckRepeat({ ...monthly, text: "Clean both hoods" })
    const [same, reworded] = db.checkRepeat.update.mock.calls.map(([x]) => x.data)
    expect(same).toMatchObject({ text: "Limpiar campana", lang: "es", translation: "Clean hood", monthDay: 1 })
    expect(reworded).toMatchObject({ text: "Clean both hoods", lang: null, translation: null })
  })

  it("stops from the check crew are on, or after it when they already did the task", async () => {
    db.checkRepeat.findFirst.mockResolvedValue(row)
    await stopCheckRepeat({ id: "r1" })
    db.checkMark.findFirst.mockResolvedValueOnce({ done: true })
    await stopCheckRepeat({ id: "r1" })
    expect(db.checkRepeat.update.mock.calls.map(([x]) => x.data)).toEqual([{ endsOn: day("2026-12-26") }, { endsOn: day("2026-12-27") }])
  })

  it("keeps today's done task when the new days leave today out", async () => {
    db.checkRepeat.findFirst.mockResolvedValue(row)
    db.checkMark.findFirst.mockResolvedValueOnce({ done: true })
    await changeCheckRepeat({ ...monthly, text: "Clean hood" })
    expect(db.checkRepeat.update.mock.calls[0][0].data).toEqual({ endsOn: day("2026-12-27") })
    expect(db.checkRepeat.create.mock.calls[0][0].data).toMatchObject({ text: "Limpiar campana", monthDay: 1, startsOn: day("2026-12-27") })
  })

  it("changes nothing once stopped, and stopping again is fine", async () => {
    db.checkRepeat.findFirst.mockResolvedValue({ ...row, endsOn: day("2026-12-27") })
    expect((await changeCheckRepeat({ ...monthly, text: "Clean hood" })).ok).toBe(false)
    expect((await stopCheckRepeat({ id: "r1" })).ok).toBe(true)
    expect(db.checkRepeat.update).not.toHaveBeenCalled()
  })
})
