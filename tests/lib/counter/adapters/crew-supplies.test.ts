import { beforeEach, expect, it, vi } from "vitest"

const db = vi.hoisted(() => ({ alert: { findMany: vi.fn() }, canonicalIngredient: { findMany: vi.fn() } }))
vi.mock("@/lib/prisma", () => ({ prisma: db }))

import { loadCrewSupplies } from "@/lib/counter/adapters/crew-supplies"

const row = (id: string, level: string, targetId: string | null) => ({
  id, storeId: "s_vn", targetId, detectedAt: new Date("2026-12-24T23:12:00Z"), store: { name: "Chris N Eddys - Van Nuys" },
  metadata: { kind: "crew-supply", name: id, level, by: "Jose R.", quote: "q", at: "", sources: [] },
})
beforeEach(() => vi.resetAllMocks())

it("reads the account's own open rows, what is out first, and skips a row it cannot read", async () => {
  db.alert.findMany.mockResolvedValue([row("Soap", "low", null), row("Lettuce", "out", "ing"), { ...row("x", "out", null), metadata: null }])
  db.canonicalIngredient.findMany.mockResolvedValue([{ id: "ing", name: "lettuce raw", photoBlobPathname: "p" }])
  const got = await loadCrewSupplies("acc", "s_vn")
  expect(got.map((r) => r.name)).toEqual(["Lettuce", "Soap"])
  expect(got[0]).toMatchObject({ store: "Van Nuys", rawName: "lettuce raw", hasPhoto: true, when: "Thu Dec 24, 3:12 pm" })
  expect(db.alert.findMany.mock.calls[0][0].where).toMatchObject({ store: { accountId: "acc" }, storeId: "s_vn", status: "OPEN" })
  expect(db.canonicalIngredient.findMany.mock.calls[0][0].where.accountId).toBe("acc")
})

it("asks for no pictures when nothing is on the list", async () => {
  db.alert.findMany.mockResolvedValue([])
  expect(await loadCrewSupplies("acc")).toEqual([])
  expect(db.canonicalIngredient.findMany).not.toHaveBeenCalled()
})
