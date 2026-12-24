// Saves on Crew & PINs that cover one person at every store they work at.
import { describe, it, expect, vi, beforeEach } from "vitest"

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }))
vi.mock("@/lib/auth-scope", () => ({ requireOwnerStore: vi.fn(), getSession: vi.fn() }))
vi.mock("@/lib/checks/quiet", () => ({ setChecksQuietUntil: vi.fn() }))
vi.mock("@/lib/checks/state-gate", () => ({ bumpChecksGen: vi.fn() }))
vi.mock("@/lib/counter/actions/checks", () => ({
  setCrewActive: vi.fn(), setCrewCanCount: vi.fn(), syncStoreCrew: vi.fn(), updateCrewMember: vi.fn(),
}))
vi.mock("@/lib/prisma", () => ({
  prisma: { crewMember: { findFirst: vi.fn(), findMany: vi.fn(), update: vi.fn() }, $transaction: vi.fn((x: unknown[]) => Promise.all(x)) },
}))

import { prisma } from "@/lib/prisma"
import { getSession, requireOwnerStore } from "@/lib/auth-scope"
import { OWNER_OFF } from "@/lib/checks/setup"
import { setCrewActive, syncStoreCrew, updateCrewMember } from "@/lib/counter/actions/checks"
import { changeCrewPin, getLatestFromHarri, savePerson, setPersonActive, undoPersonOff } from "@/lib/counter/actions/checks-crew"

const m = (fn: unknown) => fn as ReturnType<typeof vi.fn>
const crew = prisma.crewMember

beforeEach(() => {
  vi.clearAllMocks()
  m(requireOwnerStore).mockImplementation(async (id: string) => ({ id, name: "Chris N Eddy's - Glendale" }))
  m(getSession).mockResolvedValue({ user: { id: "u", accountId: "acct", role: "OWNER" } })
  m(setCrewActive).mockResolvedValue({ ok: true })
  m(updateCrewMember).mockResolvedValue({ ok: true })
  m(crew.update).mockResolvedValue({})
  vi.spyOn(console, "error").mockImplementation(() => {})
})

describe("setPersonActive", () => {
  it("switches every store once, even when one is named twice", async () => {
    expect(await setPersonActive({ crewIds: ["a", "b", "a"], active: false })).toEqual({ ok: true })
    expect(m(setCrewActive).mock.calls.map(([x]) => x)).toEqual([{ crewId: "a", active: false }, { crewId: "b", active: false }])
  })
  it("says so when only one store saved, and passes on the reason when none did", async () => {
    m(setCrewActive).mockResolvedValueOnce({ ok: true }).mockResolvedValueOnce({ ok: false, error: "Forbidden" })
    expect(await setPersonActive({ crewIds: ["a", "b"], active: false })).toMatchObject({ ok: false, error: expect.stringMatching(/one store but not every/) })
    m(setCrewActive).mockResolvedValue({ ok: false, error: "Forbidden" })
    expect(await setPersonActive({ crewIds: ["a", "b"], active: false })).toEqual({ ok: false, error: "Forbidden" })
  })
})

describe("savePerson", () => {
  it("fixing a name leaves each store's own phone and email alone", async () => {
    m(crew.findFirst).mockImplementation(async ({ where }: { where: { id: string } }) => ({ firstName: "Kevn", lastName: "Brown", email: `${where.id}@x.com` }))
    await savePerson({ crewIds: ["a", "b"], changes: { firstName: "Kevin" } })
    expect(m(updateCrewMember).mock.calls.map(([x]) => x)).toEqual(
      ["a", "b"].map((id) => ({ crewId: id, firstName: "Kevin", lastName: "Brown", email: `${id}@x.com`, phone: undefined, pin: "" })),
    )
  })
})

describe("changeCrewPin", () => {
  const row = { id: "a", storeId: "g", pin: "4829", active: true, inactiveReason: null }
  it("saves a new PIN and forgets that the old one was emailed", async () => {
    m(crew.findFirst).mockResolvedValue(row)
    expect(await changeCrewPin({ crewId: "a", pin: "7391" })).toEqual({ ok: true })
    expect(crew.update).toHaveBeenCalledWith({ where: { id: "a" }, data: { pin: "7391", pinEmailedAt: null } })
  })
  it.each(["1111", "1234", "12a4", "123"])("refuses %s before reading anything", async (pin) => {
    expect((await changeCrewPin({ crewId: "a", pin })).ok).toBe(false)
    expect(crew.findFirst).not.toHaveBeenCalled()
  })
  it("writes nothing for someone who isn't an owner, for another account's person, or for a person who is off", async () => {
    m(getSession).mockResolvedValueOnce({ user: { id: "u", accountId: "acct", role: "MANAGER" } })
    expect(await changeCrewPin({ crewId: "a", pin: "7391" })).toEqual({ ok: false, error: "Forbidden" })
    expect(crew.findFirst).not.toHaveBeenCalled()
    m(crew.findFirst).mockResolvedValue(null)
    expect(await changeCrewPin({ crewId: "a", pin: "7391" })).toEqual({ ok: false, error: "Store not found" })
    expect(m(crew.findFirst).mock.calls[0][0].where).toEqual({ id: "a", store: { accountId: "acct" } })
    m(crew.findFirst).mockResolvedValue({ ...row, active: false })
    expect((await changeCrewPin({ crewId: "a", pin: "7391" })).ok).toBe(false)
    expect(crew.update).not.toHaveBeenCalled()
  })
  it("says a PIN is taken when the save itself is refused", async () => {
    m(crew.findFirst).mockResolvedValue(row)
    m(crew.update).mockRejectedValue(Object.assign(new Error("unique"), { code: "P2002" }))
    expect(await changeCrewPin({ crewId: "a", pin: "7391" })).toEqual({ ok: false, error: "Someone at this store already has that PIN" })
  })
})

describe("undoPersonOff", () => {
  const off = (id: string, storeId: string, reason: string = OWNER_OFF) => ({ id, storeId, pin: null, active: false, inactiveReason: reason })
  const was = [{ crewId: "a", pin: "4829", canCount: true }, { crewId: "b", pin: "7391", canCount: false }]
  it("gives back the same PINs and inventory at both stores", async () => {
    m(crew.findMany).mockResolvedValueOnce([off("a", "g"), off("b", "h")]).mockResolvedValueOnce([])
    expect(await undoPersonOff(was)).toEqual({ ok: true, message: undefined })
    expect(m(crew.findMany).mock.calls[0][0].where.store).toEqual({ accountId: "acct" })
    expect(m(crew.update).mock.calls.map(([x]) => x.data)).toEqual([
      { active: true, inactiveReason: null, pin: "4829", canCount: true },
      { active: true, inactiveReason: null, pin: "7391", canCount: false },
    ])
  })
  it("picks a new PIN when the old one was handed out since", async () => {
    m(crew.findMany).mockResolvedValueOnce([off("a", "g")]).mockResolvedValueOnce([{ storeId: "g", pin: "4829" }])
    expect(await undoPersonOff([was[0]])).toMatchObject({ ok: true, message: expect.stringMatching(/new PIN/) })
    expect(m(crew.update).mock.calls[0][0].data.pin).not.toBe("4829")
  })
  it("never brings back someone Harri removed, or anyone at another owner's store", async () => {
    m(crew.findMany).mockResolvedValueOnce([off("a", "g", "Left in Harri")]).mockResolvedValueOnce([])
    await undoPersonOff([was[0]])
    // The account's own rows only: one of the two is not among them.
    m(crew.findMany).mockResolvedValueOnce([off("a", "g")])
    expect(await undoPersonOff(was)).toEqual({ ok: false, error: "Store not found" })
    expect(crew.update).not.toHaveBeenCalled()
  })
})

describe("getLatestFromHarri", () => {
  it("names who is new, who came back and who is gone, and passes on what Harri didn't send", async () => {
    m(crew.findMany)
      .mockResolvedValueOnce([{ id: "a", firstName: "Ana", active: true }, { id: "b", firstName: "Ben", active: false }, { id: "c", firstName: "Cal", active: true }])
      .mockResolvedValueOnce([
        { id: "a", firstName: "Ana", active: false }, { id: "b", firstName: "Ben", active: true },
        { id: "c", firstName: "Cal", active: true }, { id: "d", firstName: "Dee", active: true },
      ])
    m(syncStoreCrew).mockResolvedValue({ ok: true, message: "1 added. Harri didn't answer." })
    expect(await getLatestFromHarri({ storeId: "g" })).toEqual({
      ok: true, store: "Glendale", added: ["Ben", "Dee"], gone: ["Ana"], note: "Harri didn't answer.",
    })
  })
  it("asks nothing of Harri for someone who isn't the owner", async () => {
    m(requireOwnerStore).mockRejectedValue(new Error("Forbidden"))
    expect(await getLatestFromHarri({ storeId: "g" })).toEqual({ ok: false, error: "Forbidden" })
    expect(syncStoreCrew).not.toHaveBeenCalled()
  })
})
