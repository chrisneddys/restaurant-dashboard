import { beforeEach, describe, expect, it, vi } from "vitest"

const db = vi.hoisted(() => ({ checkSubmission: { deleteMany: vi.fn() } }))
vi.mock("@/lib/prisma", () => ({ prisma: db }))
const bump = vi.hoisted(() => vi.fn(async () => undefined))
vi.mock("@/lib/checks/state-gate", () => ({ bumpChecksGen: bump }))

import { reopenAfterHoursChange } from "@/lib/checks/close"
import type { CheckWindow } from "@/lib/checks/time"

/**
 * 2026-12-10 (Thursday): Glendale Night still had the Thanksgiving close of
 * 6 pm, closed itself, and stayed closed after the owner fixed the hours at
 * 8:26 pm. Saving hours that put the check back inside its window now opens
 * it again. December is PST, LA = UTC-8.
 */

const FIXED: CheckWindow = {
  opensAtMin: 960,
  submitFromMin: 960,
  dueAtMin: 1560,
  dueByWeekday: [1680, 1560, 1560, 1560, 1560, 1620, 1680],
  graceMin: 0,
  thanksgivingOff: false,
  thanksgivingOpensMin: 1020,
  thanksgivingDueMin: 1080,
}
const THU_826PM = new Date("2026-12-11T04:26:00Z")

beforeEach(() => {
  db.checkSubmission.deleteMany.mockReset().mockResolvedValue({ count: 1 })
  bump.mockClear()
})

describe("reopenAfterHoursChange", () => {
  it("opens Thursday's self-closed Night again when the new hours run to 2 am", async () => {
    const n = await reopenAfterHoursChange({ storeId: "gl", kind: "EVENING", window: FIXED, now: THU_826PM })
    expect(n).toBe(1)
    expect(db.checkSubmission.deleteMany).toHaveBeenCalledWith({
      where: { storeId: "gl", kind: "EVENING", autoClosed: true, businessDate: { in: [new Date("2026-12-10T00:00:00.000Z")] } },
    })
    expect(bump).toHaveBeenCalledOnce()
  })

  it("leaves everything alone when the new hours are already over", async () => {
    const ended = { ...FIXED, dueByWeekday: [], dueAtMin: 1140 } // 7 pm
    const n = await reopenAfterHoursChange({ storeId: "gl", kind: "EVENING", window: ended, now: THU_826PM })
    expect(n).toBe(0)
    expect(db.checkSubmission.deleteMany).not.toHaveBeenCalled()
    expect(bump).not.toHaveBeenCalled()
  })

  it("only ever touches checks that closed themselves", async () => {
    await reopenAfterHoursChange({ storeId: "gl", kind: "EVENING", window: FIXED, now: THU_826PM })
    expect(db.checkSubmission.deleteMany.mock.calls[0][0].where.autoClosed).toBe(true)
  })
})
