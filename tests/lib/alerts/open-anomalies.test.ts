import { describe, expect, it, vi } from "vitest"
import { readOpenAnomalies } from "@/lib/alerts/open-anomalies"

const ev = (id: string, day: string, targetId: string | null = null, storeId = "s1") => ({
  id,
  storeId,
  target: targetId ? "MENU_ITEM" : "REVENUE",
  targetId,
  occurredOn: new Date(day),
})
const db = (events: unknown[], closed: unknown[]) =>
  ({
    anomalyEvent: { findMany: vi.fn().mockResolvedValue(events) },
    alert: { findMany: vi.fn().mockResolvedValue(closed) },
  }) as never

describe("readOpenAnomalies", () => {
  it("counts one odd day once however many times it was saved", async () => {
    const rows = await readOpenAnomalies(
      db([ev("new", "2026-11-29"), ev("old", "2026-11-29"), ev("other", "2026-11-28"), ev("shop", "2026-11-29", null, "s2")], []),
      { storeIds: ["s1", "s2"], since: new Date("2026-11-01") },
    )
    expect(rows.map((r) => r.id)).toEqual(["new", "other", "shop"])
  })

  it("leaves out what was closed on Needs you, every copy of it, and nothing else", async () => {
    const rows = await readOpenAnomalies(
      db(
        [ev("a", "2026-12-24", "Fries"), ev("a2", "2026-12-24", "Fries"), ev("b", "2026-12-24"), ev("c", "2026-12-23", "Fries")],
        [{ storeId: "s1", target: "MENU_ITEM", targetId: "Fries", occurredOn: new Date("2026-12-24") }],
      ),
      { storeIds: ["s1"], since: new Date("2026-12-01") },
    )
    expect(rows.map((r) => r.id)).toEqual(["b", "c"])
  })
})
