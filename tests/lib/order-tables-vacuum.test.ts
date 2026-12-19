import { describe, expect, it, vi } from "vitest"
import { ORDER_TABLES_VACUUM_SQL, vacuumOrderTables } from "@/lib/order-tables-vacuum"

describe("vacuumOrderTables", () => {
  it("vacuums and analyzes the three order tables in one statement", async () => {
    const db = { $executeRawUnsafe: vi.fn().mockResolvedValue(0) }
    const ms = await vacuumOrderTables(db, () => {})
    expect(db.$executeRawUnsafe).toHaveBeenCalledTimes(1)
    expect(db.$executeRawUnsafe).toHaveBeenCalledWith(
      'VACUUM (ANALYZE) "OtterOrder", "OtterOrderItem", "OtterOrderSubItem"',
    )
    expect(ORDER_TABLES_VACUUM_SQL).toMatch(/^VACUUM \(ANALYZE\) /)
    expect(typeof ms).toBe("number")
  })

  it("never throws: a failed VACUUM is logged and returns null", async () => {
    const db = { $executeRawUnsafe: vi.fn().mockRejectedValue(new Error("must be owner")) }
    const log = vi.fn()
    await expect(vacuumOrderTables(db, log)).resolves.toBeNull()
    expect(log).toHaveBeenCalledWith(expect.stringContaining("must be owner"))
  })
})
