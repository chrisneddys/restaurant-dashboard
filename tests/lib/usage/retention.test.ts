import { describe, expect, it, vi } from "vitest"
import { rollOldUsageHours, USAGE_HOUR_DAYS } from "@/lib/usage/retention"

describe("rollOldUsageHours", () => {
  it("moves hours older than 35 days into days with one statement", async () => {
    const db = { $executeRaw: vi.fn().mockResolvedValue(12) }
    const now = new Date("2026-11-28T08:40:00Z")
    await expect(rollOldUsageHours(db as never, now)).resolves.toBe(12)
    expect(USAGE_HOUR_DAYS).toBe(35)
    expect(db.$executeRaw).toHaveBeenCalledTimes(1)
    const [strings, ...values] = db.$executeRaw.mock.calls[0]
    const sql = (strings as string[]).join("?").replace(/\s+/g, " ")
    expect(sql).toContain('DELETE FROM "UsageHour" WHERE "hour" < ?')
    expect(sql).toContain('INSERT INTO "UsageDay"')
    expect(sql).toContain('"UsageDay"."value" + EXCLUDED."value"')
    // On the hour, so no hour is ever split.
    expect(values).toEqual([new Date("2026-10-24T08:00:00Z"), "America/Los_Angeles"])
  })
})
