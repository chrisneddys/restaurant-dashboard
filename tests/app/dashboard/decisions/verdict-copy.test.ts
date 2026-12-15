// The verdict line is the one sentence the page leads with, so it is the one
// sentence that must never be wrong. These tests pin the deterministic
// composer — which is what renders whenever the LLM is unavailable, fails, or
// returns something the guard rejects — and the fact block, which is the single
// source both the prompt and the anti-hallucination allowlist are built from.

import { describe, it, expect } from "vitest"
import {
  buildVerdictFacts,
  composeVerdict,
  verdictFactBlock,
  verdictInputsHash,
  verdictSources,
  type VerdictFacts,
} from "@/lib/decisions/verdict-copy"

const facts = (over: Partial<VerdictFacts> = {}): VerdictFacts => ({
  storeName: "Hollywood",
  isAggregate: false,
  weekTotal: 56000,
  weekP10: 49000,
  weekP90: 63000,
  peakDay: { weekdayShort: "SAT", predictedRevenue: 9240 },
  laborGapHours: -11,
  laborStatus: "short",
  shortDays: 2,
  unscheduledDays: 0,
  topAction: { title: "Reprice the Double Slider", impactUsdPerWeek: 640 },
  potUsdPerWeek: 2140,
  accuracyWape: 0.064,
  accuracySample: 26,
  topBriefing: null,
  ...over,
})

describe("buildVerdictFacts", () => {
  it("takes the week's busiest day as the peak", () => {
    const f = buildVerdictFacts({
      storeName: "Hollywood",
      isAggregate: false,
      days: [
        { date: "2026-08-31", weekdayShort: "MON", predictedRevenue: 5000 },
        { date: "2026-09-05", weekdayShort: "SAT", predictedRevenue: 9240 },
        { date: "2026-09-06", weekdayShort: "SUN", predictedRevenue: 7100 },
      ],
      vitals: {
        weekForecast: { total: 21340, p10: null, p90: null, daysCounted: 3, vsPriorWeek: null },
        laborGap: {
          hours: -11,
          status: "short",
          shortDays: 2,
          heavyDays: 0,
          unscheduledDays: 0,
          unfilledSlots: 0,
        },
        splh: { actual: null, target: null, status: "unknown" },
        accuracy: { wape: 0.064, beatsBaselineBy: 0.31, sampleSize: 26 },
      },
      actions: [{ title: "Reprice the Double Slider", impactUsdPerWeek: 640 }],
      potUsdPerWeek: 2140,
    })
    expect(f.peakDay).toEqual({ weekdayShort: "SAT", predictedRevenue: 9240 })
    expect(f.topAction?.impactUsdPerWeek).toBe(640)
  })

  it("has no peak day when the week is empty", () => {
    const f = buildVerdictFacts({
      storeName: "Hollywood",
      isAggregate: false,
      days: [],
      vitals: {
        weekForecast: { total: null, p10: null, p90: null, daysCounted: 0, vsPriorWeek: null },
        laborGap: {
          hours: null,
          status: "unknown",
          shortDays: 0,
          heavyDays: 0,
          unscheduledDays: 0,
          unfilledSlots: 0,
        },
        splh: { actual: null, target: null, status: "unknown" },
        accuracy: null,
      },
      actions: [],
      potUsdPerWeek: 0,
    })
    expect(f.peakDay).toBeNull()
    expect(f.topAction).toBeNull()
  })
})

describe("verdictFactBlock", () => {
  it("formats every figure the narration is allowed to quote", () => {
    const block = verdictFactBlock(facts())
    // Never a week total, in any state — the page's own lead figure is the
    // only place a week is summed. See the block's own note.
    expect(block.week_forecast).toBeUndefined()
    expect(block.week_low).toBeUndefined()
    expect(block.week_high).toBeUndefined()
    expect(block.peak_day).toBe("SAT")
    expect(block.peak_day_forecast).toBe("$9,240")
    expect(block.labor_gap_hours).toBe("11")
    expect(block.top_action_impact).toBe("$640")
  })

  it("omits keys the data doesn't support rather than emitting a placeholder", () => {
    const block = verdictFactBlock(
      facts({ weekTotal: null, peakDay: null, accuracyWape: null, accuracySample: 0 }),
    )
    expect(block.peak_day).toBeUndefined()
    expect(block.forecast_accuracy).toBeUndefined()
  })

  it("states the labor gap as a magnitude, with direction in its own key", () => {
    const block = verdictFactBlock(facts({ laborGapHours: -11, laborStatus: "short" }))
    expect(block.labor_gap_hours).toBe("11")
    expect(block.labor_direction).toBe("short")
  })
})

describe("composeVerdict", () => {
  it("leads with the peak day and the labor gap when the week is short", () => {
    const line = composeVerdict(facts())
    expect(line).toContain("SAT")
    expect(line).toContain("$9,240")
    expect(line).toContain("11 hours short")
  })

  it("leads with the pot when labor is level", () => {
    const line = composeVerdict(facts({ laborStatus: "level", laborGapHours: -3, shortDays: 0 }))
    expect(line).toContain("$2,140")
    expect(line).not.toContain("short")
  })

  it("says the schedule is missing rather than inventing a gap", () => {
    const line = composeVerdict(
      facts({ laborStatus: "unknown", laborGapHours: null, shortDays: 0, unscheduledDays: 7 }),
    )
    expect(line.toLowerCase()).toContain("no schedule")
  })

  it("admits when there is no forecast at all", () => {
    const line = composeVerdict(
      facts({
        weekTotal: null,
        weekP10: null,
        weekP90: null,
        peakDay: null,
        topAction: null,
        potUsdPerWeek: 0,
      }),
    )
    expect(line.toLowerCase()).toContain("no forecast")
  })

  it("never trails a sentence fragment", () => {
    for (const f of [
      facts(),
      facts({ laborStatus: "level" }),
      facts({ topAction: null, potUsdPerWeek: 0 }),
      facts({ weekTotal: null, peakDay: null }),
    ]) {
      expect(composeVerdict(f).trim()).toMatch(/[.!?]$/)
    }
  })
})

describe("composeVerdict — the absorbed briefing line", () => {
  const NOTE = "Cash dips below $4,000 on Thursday."

  // page.tsx drops briefing[0] from the list on the assumption the verdict
  // carries it. If the composer ignored it, that line would vanish entirely
  // whenever the narrator is unavailable.
  it("leads with the top briefing line when there is one", () => {
    expect(composeVerdict(facts({ topBriefing: NOTE }))).toBe(NOTE)
  })

  it("falls back to the computed reading when the line is too long to set", () => {
    const long = `${"Cash is tight and the week is heavy ".repeat(8)}.`
    const line = composeVerdict(facts({ topBriefing: long }))
    expect(line).not.toBe(long)
    expect(line).toContain("SAT")
  })

  it("puts the line's own figures on the narration allowlist", () => {
    const block = verdictFactBlock(facts({ topBriefing: NOTE }))
    expect(block.headline_note).toBe(NOTE)
  })
})

describe("verdictSources", () => {
  it("names the forecast and the schedule it read", () => {
    const s = verdictSources(facts())
    expect(s.join(" · ")).toContain("REVENUE FORECAST")
    expect(s.join(" · ")).toContain("HARRI SCHEDULE")
  })

  it("cites the reconciled sample when the model has a track record", () => {
    expect(verdictSources(facts()).join(" · ")).toContain("26 RECONCILED DAYS")
  })

  it("drops the schedule citation when nothing was published", () => {
    const s = verdictSources(facts({ laborStatus: "unknown", unscheduledDays: 7 }))
    expect(s.join(" · ")).not.toContain("HARRI SCHEDULE")
  })
})

describe("verdictInputsHash", () => {
  it("is stable across calls with the same facts", () => {
    expect(verdictInputsHash(facts())).toBe(verdictInputsHash(facts()))
  })

  it("moves when a displayed figure moves", () => {
    // The peak day's forecast, not the week total: the hash is taken over the
    // block, and the block deliberately no longer carries a week total. A
    // figure the narrator cannot quote is not one the cache should re-cost on.
    expect(verdictInputsHash(facts())).not.toBe(
      verdictInputsHash(facts({ peakDay: { weekdayShort: "SAT", predictedRevenue: 9999 } })),
    )
  })

  // The cache exists to bound API spend. A float wobbling in a decimal place
  // the page never renders must not buy a new sentence.
  it("holds steady when a change rounds away before display", () => {
    expect(verdictInputsHash(facts({ weekTotal: 56000 }))).toBe(
      verdictInputsHash(facts({ weekTotal: 56000.4 })),
    )
  })

  it("moves when the labor direction flips without changing magnitude", () => {
    expect(verdictInputsHash(facts({ laborGapHours: -11, laborStatus: "short" }))).not.toBe(
      verdictInputsHash(facts({ laborGapHours: 11, laborStatus: "heavy" })),
    )
  })
})
