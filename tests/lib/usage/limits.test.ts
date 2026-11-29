import { describe, expect, it } from "vitest"
import { keyStatus, limitFor, LIMITS, statusOf } from "@/lib/usage/limits"

describe("limits", () => {
  it("watches from 70% and acts from 90%", () => {
    expect(statusOf(69, 100)).toBe("ok")
    expect(statusOf(70, 100)).toBe("watch")
    expect(statusOf(89.9, 100)).toBe("watch")
    expect(statusOf(90, 100)).toBe("act")
    expect(statusOf(500, 100)).toBe("act")
  })

  it("never divides by a limit that is not positive", () => {
    expect(statusOf(5, 0)).toBe("ok")
    expect(statusOf(5, -1)).toBe("ok")
    expect(statusOf(Number.NaN, 100)).toBe("ok")
  })

  it("watches a key 60 days before it ends and acts once it has", () => {
    const now = new Date("2026-11-28T12:00:00Z")
    const inDays = (n: number) => new Date(now.getTime() + n * 86_400_000)
    expect(keyStatus(null, now)).toBe("ok")
    expect(keyStatus(inDays(61), now)).toBe("ok")
    expect(keyStatus(inDays(60), now)).toBe("watch")
    expect(keyStatus(inDays(1), now)).toBe("watch")
    expect(keyStatus(inDays(-1), now)).toBe("act")
  })

  it("lists each limit once, with a positive number", () => {
    const seen = new Set<string>()
    for (const l of LIMITS) {
      expect(l.limit, `${l.service}/${l.metric}`).toBeGreaterThan(0)
      const key = `${l.service}|${l.metric}|${l.period}`
      expect(seen.has(key), key).toBe(false)
      seen.add(key)
    }
  })

  it("holds the limits the two old constants got wrong", () => {
    expect(limitFor("upstash", "commands")).toMatchObject({ limit: 500_000, period: "month", basis: "plan" })
    expect(limitFor("neon", "storageBytes")?.plan).toBe("Launch")
    expect(limitFor("resend", "sent", "day")?.limit).toBe(100)
    expect(limitFor("resend", "sent", "month")?.limit).toBe(3_000)
    expect(limitFor("nobody", "nothing")).toBeNull()
  })
})
