// Section on/off in the checklist editor. Pinned: an off section is saved with
// its tasks (not deleted); crew's list leaves it out; a list with every
// section off is refused; copying to other stores carries the switch.

import { describe, it, expect, vi, beforeEach } from "vitest"

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }))
// Reopening a self-closed check on new hours has its own test (reopen-after-hours).
vi.mock("@/lib/checks/close", () => ({ reopenAfterHoursChange: vi.fn(async () => 0) }))
vi.mock("next-auth", () => ({ getServerSession: vi.fn() }))
vi.mock("@/lib/auth", () => ({ authOptions: {}, hasOwnerAccess: () => true }))
vi.mock("@/lib/auth-scope", () => ({ requireOwnerStore: vi.fn() }))
vi.mock("@/lib/checks/email", () => ({ sendPinEmail: vi.fn() }))
const paused = vi.hoisted(() => ({ rows: [] as unknown[] }))
vi.mock("@/lib/prisma", () => ({
  prisma: {
    $transaction: vi.fn(),
    checkMessage: { findMany: vi.fn(async () => []) },
    notBuying: { findMany: async () => paused.rows },
    checkRepeat: { findMany: vi.fn(async () => []) },
    checkTemplate: { findUnique: vi.fn(), findUniqueOrThrow: vi.fn(), update: vi.fn(), create: vi.fn() },
    checkSection: { deleteMany: vi.fn(), update: vi.fn(), create: vi.fn() },
    checkItem: { deleteMany: vi.fn(), update: vi.fn(), create: vi.fn() },
    store: { findMany: vi.fn() },
  },
}))

import { prisma } from "@/lib/prisma"
import { saveChecklist } from "@/lib/counter/actions/checks"
import { loadSections } from "@/lib/checks/sections"

const asMock = (fn: unknown) => fn as ReturnType<typeof vi.fn>

const base = {
  storeId: "st_1",
  kind: "EVENING" as const,
  opensAtMin: 1050,
  submitFromMin: 1050,
  dueAtMin: 1500,
  graceMin: 0,
  enabled: true,
}
const kitchen = { id: "sec_k", nameEn: "Kitchen", nameEs: "Cocina", enabled: true, items: [{ id: "it_1", en: "Sweep", es: "", photoRequired: false }] }
const sink = { id: "sec_s", nameEn: "Sink & dishes", nameEs: "", enabled: false, items: [{ id: "it_2", en: "Wash dishes", es: "", photoRequired: true }] }

beforeEach(() => {
  vi.clearAllMocks()
  asMock(prisma.$transaction).mockImplementation((fn: (tx: typeof prisma) => unknown) => fn(prisma))
  asMock(prisma.checkTemplate.findUnique).mockResolvedValue({
    id: "tpl_1",
    sections: [
      { id: "sec_k", items: [{ id: "it_1" }] },
      { id: "sec_s", items: [{ id: "it_2" }] },
    ],
  })
  asMock(prisma.checkSection.update).mockImplementation(({ where }: { where: { id: string } }) => Promise.resolve({ id: where.id }))
  asMock(prisma.checkSection.create).mockResolvedValue({ id: "sec_created" })
  asMock(prisma.checkItem.update).mockImplementation(({ where }: { where: { id: string } }) => Promise.resolve({ id: where.id }))
  asMock(prisma.checkItem.create).mockResolvedValue({ id: "it_created" })
})

describe("saveChecklist with a section off", () => {
  it("keeps the off section and its tasks, saved as off", async () => {
    const r = await saveChecklist({ ...base, sections: [kitchen, sink] })
    expect(r.ok).toBe(true)
    // Nothing that is still on the page is deleted: with nothing removed, no delete runs at all.
    expect(prisma.checkSection.deleteMany).not.toHaveBeenCalled()
    expect(prisma.checkItem.deleteMany).not.toHaveBeenCalled()
    const updates = asMock(prisma.checkSection.update).mock.calls.map((c) => [c[0].where.id, c[0].data.enabled])
    expect(updates).toEqual([["sec_k", true], ["sec_s", false]])
    expect(prisma.checkItem.update).toHaveBeenCalledTimes(2)
  })

  it("treats a section with no switch sent as on", async () => {
    const { enabled: _drop, ...old } = kitchen
    void _drop
    const r = await saveChecklist({ ...base, sections: [old] })
    expect(r.ok).toBe(true)
    expect(asMock(prisma.checkSection.update).mock.calls[0][0].data.enabled).toBe(true)
  })

  it("refuses a list where every section is off", async () => {
    const r = await saveChecklist({ ...base, sections: [{ ...kitchen, enabled: false }, sink] })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error).toMatch(/Every section is off/)
    expect(prisma.$transaction).not.toHaveBeenCalled()
  })
})

describe("crew's list", () => {
  it("asks only for sections that are on", async () => {
    asMock(prisma.checkTemplate.findUnique).mockResolvedValue({ sections: [] })
    await loadSections("st_1", "EVENING", "2026-12-24")
    const q = asMock(prisma.checkTemplate.findUnique).mock.calls[0][0]
    expect(q.select.sections.where).toEqual({ enabled: true })
  })
  it("leaves off the prep of an item the store is not buying, and a section left empty by it (#582)", async () => {
    const item = (id: string, textEn: string) => ({ id, textEn, textEs: null, photoRequired: false, helpEn: null, helpEs: null, helpPhotos: [], helpTicks: false })
    asMock(prisma.checkTemplate.findUnique).mockResolvedValue({ sections: [
      { id: "a", nameEn: "Kitchen", nameEs: null, items: [item("t", "Prep tomato to bring it to 1.5 trays"), item("l", "Prep lettuce")] },
      { id: "b", nameEn: "Extra", nameEs: null, items: [item("t2", "Slice tomatoes")] },
    ] })
    paused.rows = [{ storeId: "st_1", canonicalIngredientId: "tom", canonicalIngredient: { name: "imported fresh tomato bulk 5x6 fresh" } }]
    const got = await loadSections("st_1", "MORNING", "2026-12-24")
    paused.rows = []
    expect(got.map((s) => [s.id, s.items.map((i) => i.id)])).toEqual([["a", ["l"]]])
  })
})

describe("copying a list to other stores", () => {
  it("keeps each store's own on/off for the check and carries section switches", async () => {
    const { copyChecklistToOtherStores } = await import("@/lib/counter/actions/checks")
    const source = {
      id: "tpl_1", opensAtMin: 1050, submitFromMin: 1050, dueAtMin: 1500, dueByWeekday: [], graceMin: 0, enabled: true,
      store: { accountId: "acc_1" },
      sections: [
        { id: "sec_k", nameEn: "Kitchen", nameEs: null, enabled: true, items: [{ textEn: "Sweep", textEs: null, photoRequired: false }] },
        { id: "sec_s", nameEn: "Sink", nameEs: null, enabled: false, items: [{ textEn: "Dishes", textEs: null, photoRequired: false }] },
      ],
    }
    const target = { id: "tpl_2", enabled: false, sections: [] }
    asMock(prisma.checkTemplate.findUnique).mockImplementation(({ where }: { where: { storeId_kind: { storeId: string } } }) =>
      Promise.resolve(where.storeId_kind.storeId === "st_1" ? source : target),
    )
    asMock(prisma.store.findMany).mockResolvedValue([{ id: "st_2" }])
    asMock(prisma.checkSection.create).mockResolvedValue({ id: "new" })
    const r = await copyChecklistToOtherStores({ storeId: "st_1", kind: "EVENING" })
    expect(r.ok).toBe(true)
    expect(asMock(prisma.checkTemplate.update).mock.calls[0][0].data.enabled).toBe(false)
    expect(asMock(prisma.checkSection.create).mock.calls.map((c) => c[0].data.enabled)).toEqual([true, false])
  })
})

describe("a check switched off", () => {
  it("can be saved with every section off", async () => {
    const r = await saveChecklist({ ...base, enabled: false, sections: [{ ...kitchen, enabled: false }, sink] })
    expect(r.ok).toBe(true)
  })
})

describe("loadSections with a repeating task", () => {
  it("adds it on its days only, in the day's own section", async () => {
    asMock(prisma.checkTemplate.findUnique).mockResolvedValue({ sections: [] })
    asMock(prisma.checkRepeat.findMany).mockResolvedValue([
      { id: "r1", storeId: "st_1", kind: "EVENING", text: "Clean hood", lang: "en", translation: "Limpiar campana", photoRequired: true, weekdays: [2], monthDay: null, startsOn: new Date("2026-12-26T00:00:00Z"), endsOn: null },
    ])
    expect(await loadSections("st_1", "EVENING", "2026-12-28")).toEqual([])
    expect(await loadSections("st_1", "EVENING", "2026-12-29")).toMatchObject([
      { id: "extra", en: "Tonight only", items: [{ id: "r1", en: "Clean hood", es: "Limpiar campana", photoRequired: true }] },
    ])
  })
})
