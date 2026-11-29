import { describe, expect, it, vi } from "vitest"
import { applyPending, parsePending } from "@/lib/usage/rollup"

const H = "2026-11-28T08:00:00.000Z"
const payload = (rows: unknown[], v: unknown = 1) => ({ v, instance: "abcd1234", rows })

describe("parsePending", () => {
  it("sums rows with the same hour, source and metric across payloads", () => {
    const got = parsePending([
      JSON.stringify(payload([[H, "tv", "calls", 2], [H, "phone", "calls", 1]])),
      JSON.stringify(payload([[H, "tv", "calls", 3]])),
    ])
    expect(got.skipped).toBe(0)
    expect(got.rows).toEqual([[H, "tv", "calls", 5], [H, "phone", "calls", 1]])
  })

  it("accepts an entry Upstash has already parsed", () => {
    expect(parsePending([payload([[H, "all", "cpuMs", 12.5]])]).rows).toEqual([[H, "all", "cpuMs", 12.5]])
  })

  it("skips what it cannot read and keeps the neighbours", () => {
    const got = parsePending([
      "not json",
      JSON.stringify(payload([[H, "tv", "calls", 1]], 2)),
      JSON.stringify({ v: 1, rows: "nope" }),
      null,
      42,
      JSON.stringify(
        payload([
          [H, "tv", "calls", 1],
          [H, "martian", "calls", 1],
          [H, "tv", "calls", Number.NaN],
          [H, "tv", "calls", -4],
          [H, "tv", "calls", "7"],
          ["yesterday", "tv", "calls", 1],
          ["2026-11-28T08:30:00.000Z", "tv", "calls", 1],
          [H, "tv", "x".repeat(200), 1],
          [H, "tv", "", 1],
          [H, "tv"],
          "row",
        ]),
      ),
    ])
    expect(got.rows).toEqual([[H, "tv", "calls", 1]])
    expect(got.skipped).toBe(5 + 10)
  })

  it("returns nothing for nothing", () => {
    expect(parsePending([])).toEqual({ rows: [], skipped: 0 })
  })
})

describe("applyPending", () => {
  it("makes no query for no rows", async () => {
    const db = { $executeRaw: vi.fn() }
    await expect(applyPending(db as never, [])).resolves.toBe(0)
    expect(db.$executeRaw).not.toHaveBeenCalled()
  })

  it("adds every row with one statement", async () => {
    const db = { $executeRaw: vi.fn().mockResolvedValue(2) }
    await expect(
      applyPending(db as never, [[H, "tv", "calls", 5], [H, "phone", "dbQueries", 9]]),
    ).resolves.toBe(2)
    expect(db.$executeRaw).toHaveBeenCalledTimes(1)
    const [strings, ...values] = db.$executeRaw.mock.calls[0]
    const sql = (strings as string[]).join("?")
    expect(sql).toContain('ON CONFLICT ("hour", "source", "metric")')
    expect(sql).toContain('"UsageHour"."value" + EXCLUDED."value"')
    expect(values).toEqual([[H, H], ["tv", "phone"], ["calls", "dbQueries"], [5, 9]])
  })
})
