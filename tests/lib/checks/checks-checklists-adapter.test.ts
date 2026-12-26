import { beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@/lib/account-stores", () => ({ getAccountStores: vi.fn() }))
vi.mock("@/lib/checks/setup", () => ({ ensureCheckSetup: vi.fn() }))
vi.mock("@/lib/prisma", () => ({ prisma: { checkTemplate: { findMany: vi.fn() }, checkSection: { findMany: vi.fn() }, checkItem: { findMany: vi.fn() }, checkRepeat: { findMany: vi.fn(async () => []) } } }))

import { getAccountStores } from "@/lib/account-stores"
import { ensureCheckSetup } from "@/lib/checks/setup"
import { loadChecklists } from "@/lib/counter/adapters/checks-checklists"
import { prisma } from "@/lib/prisma"

const mock = (f: unknown) => f as ReturnType<typeof vi.fn>
const tpl = (id: string, kind: string) => ({
  id, storeId: "st", kind, enabled: true, opensAtMin: 540, submitFromMin: 990, dueAtMin: 1110, dueByWeekday: [], graceMin: 0,
  thanksgivingOff: false, thanksgivingOpensMin: null, thanksgivingDueMin: null, christmasOff: false, christmasOpensMin: null, christmasDueMin: null,
})

beforeEach(() => {
  vi.clearAllMocks()
  mock(getAccountStores).mockResolvedValue([{ id: "st", name: "Chris Neddy's Hollywood", isActive: true, checkCode: "c" }])
  mock(prisma.checkTemplate.findMany).mockResolvedValue([tpl("m", "MORNING"), tpl("n", "EVENING")])
  mock(prisma.checkSection.findMany).mockResolvedValue([{ id: "s", templateId: "n", nameEn: "Kitchen", nameEs: null, enabled: true }])
  mock(prisma.checkItem.findMany).mockResolvedValue([{ id: "i", sectionId: "s", textEn: "Lock", textEs: null, photoRequired: false, helpEn: null, helpEs: null, helpPhotos: [], helpTicks: false }])
})

describe("loadChecklists", () => {
  it("reads every list in one round, each read held to the account", async () => {
    const d = await loadChecklists("acc", new Date("2026-12-24T20:00:00Z"))
    expect(d?.lists.map((l) => l.key)).toEqual(["st-night", "st-morning"])
    expect(d?.lists[0].sections[0].items[0]).toMatchObject({ id: "i", en: "Lock", es: "" })
    expect(getAccountStores).toHaveBeenCalledWith("acc")
    for (const m of [prisma.checkTemplate, prisma.checkSection, prisma.checkItem, prisma.checkRepeat]) {
      expect(m.findMany).toHaveBeenCalledTimes(1)
      expect(JSON.stringify(mock(m.findMany).mock.calls[0][0].where)).toContain('"accountId":"acc"')
    }
    expect(ensureCheckSetup).not.toHaveBeenCalled()
  })
})
