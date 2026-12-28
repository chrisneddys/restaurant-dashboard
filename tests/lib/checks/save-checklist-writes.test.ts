// saveChecklist writes only what changed. The Checklists editor saves by
// itself a moment after each edit, so an unchanged row must cost nothing.
// Pinned with mocked Prisma: unchanged = zero row writes; a rename = one
// update; a reorder writes only the rows that moved; new and removed rows;
// saved ids in the order sent; hours untouched = no template update and no
// reopen check.

import { describe, it, expect, vi, beforeEach } from "vitest"

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }))
vi.mock("@/lib/checks/close", () => ({ reopenAfterHoursChange: vi.fn(async () => 0) }))
vi.mock("@/lib/checks/quiet", () => ({ setChecksQuietUntil: vi.fn(async () => undefined) }))
vi.mock("@/lib/checks/state-gate", () => ({ bumpChecksGen: vi.fn(async () => undefined) }))
vi.mock("next-auth", () => ({ getServerSession: vi.fn() }))
vi.mock("@/lib/auth", () => ({ authOptions: {}, hasOwnerAccess: () => true }))
vi.mock("@/lib/auth-scope", () => ({ requireOwnerStore: vi.fn(), getSession: vi.fn() }))
vi.mock("@/lib/checks/email", () => ({ sendPinEmail: vi.fn() }))
vi.mock("@/lib/prisma", () => ({
  prisma: {
    $transaction: vi.fn(),
    checkTemplate: { findUnique: vi.fn(), findUniqueOrThrow: vi.fn(), update: vi.fn(), create: vi.fn() },
    checkSection: { deleteMany: vi.fn(), update: vi.fn(), create: vi.fn() },
    checkItem: { findMany: vi.fn(), deleteMany: vi.fn(), update: vi.fn(), create: vi.fn() },
    store: { findMany: vi.fn() },
  },
}))

import { prisma } from "@/lib/prisma"
import { saveChecklist } from "@/lib/counter/actions/checks"
import { reopenAfterHoursChange } from "@/lib/checks/close"
import { revalidatePath } from "next/cache"

const asMock = (fn: unknown) => fn as ReturnType<typeof vi.fn>

const HOURS = {
  opensAtMin: 540,
  submitFromMin: 990,
  dueAtMin: 1110,
  dueByWeekday: [] as number[],
  graceMin: 0,
  enabled: true,
  thanksgivingOff: false,
  thanksgivingOpensMin: null,
  thanksgivingDueMin: null,
  christmasOff: false,
  christmasOpensMin: null,
  christmasDueMin: null,
}

/** A saved check: 3 sections of 15 tasks (45 in all), every field read. */
function savedCheck() {
  return {
    id: "tpl",
    ...HOURS,
    sections: [0, 1, 2].map((s) => ({
      id: `sec_${s}`,
      position: s,
      nameEn: `Section ${s}`,
      nameEs: null,
      photoRequired: false,
      enabled: true,
      items: Array.from({ length: 15 }, (_, i) => ({
        id: `it_${s}_${i}`,
        sectionId: `sec_${s}`,
        position: i,
        textEn: `Task ${s}.${i}`,
        textEs: i % 2 ? `Tarea ${s}.${i}` : null,
        photoRequired: i === 3,
        helpEn: i === 0 ? "Turn on the lights\nTurn on the hood" : null,
        helpEs: null,
        helpPhotos: [],
        helpTicks: i === 0,
      })),
    })),
  }
}

/** What the editor sends for that same check, unchanged. */
function sameInput() {
  const t = savedCheck()
  return {
    storeId: "st",
    kind: "MORNING" as const,
    opensAtMin: HOURS.opensAtMin,
    submitFromMin: HOURS.submitFromMin,
    dueAtMin: HOURS.dueAtMin,
    dueByWeekday: [],
    graceMin: 0,
    enabled: true,
    thanksgivingOff: false,
    thanksgivingOpensMin: null,
    thanksgivingDueMin: null,
    christmasOff: false,
    christmasOpensMin: null,
    christmasDueMin: null,
    sections: t.sections.map((s) => ({
      id: s.id,
      nameEn: s.nameEn,
      nameEs: "",
      enabled: true,
      items: s.items.map((i) => ({
        id: i.id,
        en: i.textEn,
        es: i.textEs ?? "",
        photoRequired: i.photoRequired,
        helpEn: i.helpEn ?? "",
        helpEs: "",
        helpPhotos: [] as string[],
        helpTicks: i.helpTicks,
      })),
    })),
  }
}

/** Every row write the save made (creates, updates, deletes), template update apart. */
const rowWrites = () =>
  [prisma.checkSection.update, prisma.checkSection.create, prisma.checkSection.deleteMany, prisma.checkItem.update, prisma.checkItem.create, prisma.checkItem.deleteMany]
    .map((f) => asMock(f).mock.calls.length)
    .reduce((a, b) => a + b, 0)

let created = 0
beforeEach(() => {
  vi.clearAllMocks()
  created = 0
  asMock(prisma.$transaction).mockImplementation((fn: (tx: typeof prisma) => unknown) => fn(prisma))
  asMock(prisma.checkTemplate.findUnique).mockResolvedValue(savedCheck())
  asMock(prisma.checkTemplate.findUniqueOrThrow).mockResolvedValue({})
  asMock(prisma.checkSection.update).mockImplementation(({ where }: { where: { id: string } }) => Promise.resolve({ id: where.id }))
  asMock(prisma.checkSection.create).mockImplementation(() => Promise.resolve({ id: `sec_new_${++created}` }))
  asMock(prisma.checkItem.update).mockImplementation(({ where }: { where: { id: string } }) => Promise.resolve({ id: where.id }))
  asMock(prisma.checkItem.create).mockImplementation(() => Promise.resolve({ id: `it_new_${++created}` }))
})

describe("saveChecklist writes only what changed", () => {
  it("switching a check on starts its count now; any other change leaves it (#462)", async () => {
    asMock(prisma.checkTemplate.findUnique).mockResolvedValue({ ...savedCheck(), enabled: false })
    await saveChecklist(sameInput())
    expect(asMock(prisma.checkTemplate.update).mock.calls[0][0].data.activeSince).toBeInstanceOf(Date)

    asMock(prisma.checkTemplate.update).mockClear()
    asMock(prisma.checkTemplate.findUnique).mockResolvedValue(savedCheck())
    await saveChecklist({ ...sameInput(), dueAtMin: HOURS.dueAtMin + 30 })
    await saveChecklist({ ...sameInput(), enabled: false })
    expect(prisma.checkTemplate.update).toHaveBeenCalledTimes(2)
    for (const [arg] of asMock(prisma.checkTemplate.update).mock.calls) expect(arg.data).not.toHaveProperty("activeSince")
  })

  it("an unchanged save writes nothing: no transaction, no template update, no reopen check, no revalidate", async () => {
    const r = await saveChecklist(sameInput())
    expect(r.ok).toBe(true)
    expect(rowWrites()).toBe(0)
    expect(prisma.$transaction).not.toHaveBeenCalled()
    expect(prisma.checkTemplate.update).not.toHaveBeenCalled()
    expect(reopenAfterHoursChange).not.toHaveBeenCalled()
    expect(revalidatePath).not.toHaveBeenCalled()
    // The ids still come back, in the order sent.
    expect(r.ok && "saved" in r && r.saved[1]).toEqual({ id: "sec_1", items: Array.from({ length: 15 }, (_, i) => `it_1_${i}`) })
  })

  it("renaming one task in a 45-task list is one update, and the hours are left alone", async () => {
    const input = sameInput()
    input.sections[1].items[7].en = "Mop the walk-in"
    const r = await saveChecklist(input)
    expect(r.ok).toBe(true)
    expect(rowWrites()).toBe(1)
    expect(prisma.checkItem.update).toHaveBeenCalledTimes(1)
    const call = asMock(prisma.checkItem.update).mock.calls[0][0]
    expect(call.where.id).toBe("it_1_7")
    expect(call.data.textEn).toBe("Mop the walk-in")
    expect(call.data.sectionId).toBeUndefined()
    expect(prisma.checkTemplate.update).not.toHaveBeenCalled()
    expect(reopenAfterHoursChange).not.toHaveBeenCalled()
    expect(revalidatePath).toHaveBeenCalled()
  })

  it("a reorder writes only the rows whose place changed", async () => {
    const input = sameInput()
    // Swap tasks 2 and 3 of the first section.
    const items = input.sections[0].items
    ;[items[2], items[3]] = [items[3], items[2]]
    await saveChecklist(input)
    expect(rowWrites()).toBe(2)
    const moved = asMock(prisma.checkItem.update).mock.calls.map((c) => [c[0].where.id, c[0].data.position])
    expect(moved).toEqual([["it_0_3", 2], ["it_0_2", 3]])
  })

  it("an hours change updates the template and asks whether a closed check reopens, with no row writes", async () => {
    const input = sameInput()
    input.dueAtMin = 1140
    await saveChecklist(input)
    expect(rowWrites()).toBe(0)
    expect(prisma.checkTemplate.update).toHaveBeenCalledTimes(1)
    expect(asMock(prisma.checkTemplate.update).mock.calls[0][0].data.dueAtMin).toBe(1140)
    expect(reopenAfterHoursChange).toHaveBeenCalledTimes(1)
  })

  it("a tab that never saw a task does not delete it (knownIds)", async () => {
    // This editor loaded before another tab added it_2_14 and it_1_3: its
    // draft lacks them, and so does the list of ids it has been shown.
    const input = sameInput()
    input.sections[2].items.splice(14, 1)
    input.sections[1].items.splice(3, 1)
    const knownIds = input.sections.flatMap((sec) => [sec.id, ...sec.items.map((i) => i.id)]).filter((id): id is string => Boolean(id))
    // It did see it_0_0, and removed it.
    input.sections[0].items.splice(0, 1)
    const r = await saveChecklist({ ...input, knownIds })
    expect(r.ok).toBe(true)
    expect(prisma.checkItem.deleteMany).toHaveBeenCalledTimes(1)
    expect(asMock(prisma.checkItem.deleteMany).mock.calls[0][0].where.id.in).toEqual(["it_0_0"])
    expect(prisma.checkSection.deleteMany).not.toHaveBeenCalled()
  })

  it("a new task is one create; a removed task is one delete; ids come back in the order sent", async () => {
    const input = sameInput()
    input.sections[2].items.splice(4, 1)
    input.sections[2].items.splice(0, 0, { id: undefined as unknown as string, en: "Unlock the door", es: "", photoRequired: false, helpEn: "", helpEs: "", helpPhotos: [], helpTicks: false })
    const r = await saveChecklist(input)
    expect(r.ok).toBe(true)
    expect(prisma.checkItem.create).toHaveBeenCalledTimes(1)
    expect(asMock(prisma.checkItem.create).mock.calls[0][0].data).toMatchObject({ sectionId: "sec_2", position: 0, textEn: "Unlock the door" })
    expect(prisma.checkItem.deleteMany).toHaveBeenCalledTimes(1)
    expect(asMock(prisma.checkItem.deleteMany).mock.calls[0][0].where.id.in).toEqual(["it_2_4"])
    expect(prisma.checkSection.deleteMany).not.toHaveBeenCalled()
    // Tasks 1–3 moved down one place (the new one took 0); 5–14 kept theirs after the removal.
    expect(asMock(prisma.checkItem.update).mock.calls.map((c) => c[0].where.id)).toEqual(["it_2_0", "it_2_1", "it_2_2", "it_2_3"])
    const saved = r.ok && "saved" in r ? r.saved : []
    expect(saved[2].items.slice(0, 3)).toEqual(["it_new_1", "it_2_0", "it_2_1"])
    expect(saved[2].items).toHaveLength(15)
  })

  it("a new section is created with its tasks; a removed section is one delete", async () => {
    const input = sameInput()
    input.sections.splice(0, 1)
    input.sections.push({
      id: undefined as unknown as string,
      nameEn: "Patio",
      nameEs: "",
      enabled: true,
      items: [{ id: undefined as unknown as string, en: "Wipe patio tables", es: "", photoRequired: false, helpEn: "", helpEs: "", helpPhotos: [], helpTicks: false }],
    })
    const r = await saveChecklist(input)
    expect(r.ok).toBe(true)
    expect(prisma.checkSection.deleteMany).toHaveBeenCalledTimes(1)
    expect(prisma.checkItem.deleteMany).toHaveBeenCalledTimes(1)
    // The two kept sections each moved up one place: their own row only, not their tasks.
    expect(asMock(prisma.checkSection.update).mock.calls.map((c) => [c[0].where.id, c[0].data.position])).toEqual([["sec_1", 0], ["sec_2", 1]])
    expect(prisma.checkItem.update).not.toHaveBeenCalled()
    expect(prisma.checkSection.create).toHaveBeenCalledTimes(1)
    expect(asMock(prisma.checkItem.create).mock.calls[0][0].data.sectionId).toBe("sec_new_1")
    const saved = r.ok && "saved" in r ? r.saved : []
    expect(saved.map((s) => s.id)).toEqual(["sec_1", "sec_2", "sec_new_1"])
    expect(saved[2].items).toEqual(["it_new_2"])
  })

  it("a how-to edit that only adds blank lines is not a change (stored text is trimmed)", async () => {
    const input = sameInput()
    input.sections[0].items[0].helpEn = "Turn on the lights\n\n  Turn on the hood  \n"
    await saveChecklist(input)
    expect(rowWrites()).toBe(0)
  })

  it("Undo after a save brings the task back under its own id, so crew's ticks stay on it", async () => {
    const input = sameInput()
    const knownIds = input.sections.flatMap((x) => [x.id, ...x.items.map((i) => i.id)])
    const gone = savedCheck()
    gone.sections[0].items.splice(0, 1)
    asMock(prisma.checkTemplate.findUnique).mockResolvedValue(gone)
    asMock(prisma.checkItem.findMany).mockResolvedValue([])
    await saveChecklist({ ...input, knownIds })
    expect(asMock(prisma.checkItem.create).mock.calls[0][0].data).toMatchObject({ id: "it_0_0", textEn: "Task 0.0" })
  })

  it("an id the check never showed is never written as asked", async () => {
    const input = sameInput()
    input.sections[0].items[0].id = "somebody_elses"
    await saveChecklist({ ...input, knownIds: ["it_0_0"] })
    expect(asMock(prisma.checkItem.create).mock.calls[0]?.[0].data.id).toBeUndefined()
  })

  it("Christmas hours are part of the hours: saved, and refused when they close before they open", async () => {
    await saveChecklist({ ...sameInput(), christmasOpensMin: 540, christmasDueMin: 780 })
    expect(asMock(prisma.checkTemplate.update).mock.calls[0][0].data).toMatchObject({ christmasOff: false, christmasOpensMin: 540, christmasDueMin: 780 })
    const r = await saveChecklist({ ...sameInput(), christmasOpensMin: 780, christmasDueMin: 540 })
    expect(r.ok).toBe(false)
    expect(!r.ok && r.error).toContain("Christmas")
  })

  it("still validates before reading anything", async () => {
    const input = sameInput()
    input.sections[0].items[0].en = ""
    const r = await saveChecklist(input)
    expect(r).toEqual({ ok: false, error: "A task is empty" })
    expect(prisma.checkTemplate.findUnique).not.toHaveBeenCalled()
  })
})

describe("copying to picked stores", () => {
  it("asks only for the stores picked, inside the account, never the source", async () => {
    const { copyChecklistToOtherStores } = await import("@/lib/counter/actions/checks")
    asMock(prisma.checkTemplate.findUnique).mockResolvedValue({ ...savedCheck(), store: { accountId: "acc" } })
    asMock(prisma.store.findMany).mockResolvedValue([])
    const r = await copyChecklistToOtherStores({ storeId: "st", kind: "MORNING", toStoreIds: ["st_2", "st"] })
    expect(r).toMatchObject({ ok: true, copied: [] })
    expect(asMock(prisma.store.findMany).mock.calls[0][0].where).toEqual({ accountId: "acc", isActive: true, id: { in: ["st_2"] } })
  })

  it("refuses an empty pick", async () => {
    const { copyChecklistToOtherStores } = await import("@/lib/counter/actions/checks")
    const r = await copyChecklistToOtherStores({ storeId: "st", kind: "MORNING", toStoreIds: [] })
    expect(r).toEqual({ ok: false, error: "Pick at least one store to copy to." })
  })
})
