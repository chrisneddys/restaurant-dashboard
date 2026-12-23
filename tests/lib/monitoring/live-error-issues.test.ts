import { describe, expect, it } from "vitest"
import { issueBody, keyOf, planIssues, type LiveErrorIssue } from "@/lib/monitoring/live-error-issues"
import type { LiveError } from "@/lib/monitoring/live-errors"

const err = (over: Partial<LiveError> = {}): LiveError => ({
  key: "aaaaaaaaaaaa",
  what: "The /m/count page would not open",
  message: "x is not defined",
  severity: "high",
  frontend: false,
  trusted: true,
  count: 1,
  firstSeen: "2026-12-22T10:00:00.000Z",
  lastSeen: "2026-12-22T12:00:00.000Z",
  refs: ["ErrorEvent ev1"],
  frames: [],
  ...over,
})
const issue = (e: LiveError, over: Partial<LiveErrorIssue> = {}): LiveErrorIssue => ({
  number: 7,
  state: "open",
  stateReason: null,
  closedAt: null,
  body: issueBody(e),
  labels: ["live-error", "auto-found"],
  ...over,
})
// One build, twenty minutes after the fix in these tests merged.
const BUILDS = ["2026-12-22T11:20:00.000Z"]
const key = (i: number) => i.toString(16).padStart(12, "0")

describe("planIssues", () => {
  it("opens an issue the daily fixer will take", () => {
    const [step] = planIssues([err()], [], BUILDS)
    expect(step).toMatchObject({ do: "create", labels: ["live-error", "auto-found", "severity:high"] })
    expect(keyOf((step as { body: string }).body)).toBe("aaaaaaaaaaaa")
  })

  it("keeps one issue for a repeating error, and only touches its facts", () => {
    const open = issue(err())
    open.body += "\n\nAn agent's note."
    expect(planIssues([err()], [open], BUILDS)).toEqual([])
    const [step] = planIssues([err({ count: 9, lastSeen: "2026-12-22T15:00:00.000Z" })], [open], BUILDS)
    expect(step).toMatchObject({ do: "refresh", number: 7 })
    expect((step as { body: string }).body).toContain("check: 9 (")
    expect((step as { body: string }).body).toContain("An agent's note.")
  })

  it("reopens when the error outlives its fix, and frees it for the next batch", () => {
    const closed = issue(err(), { state: "closed", stateReason: "completed", closedAt: "2026-12-22T11:00:00.000Z", labels: ["auto-found", "in-batch"] })
    // The build carrying the fix had only just started.
    expect(planIssues([err()], [closed], BUILDS)).toEqual([])
    expect(planIssues([err({ lastSeen: "2026-12-22T15:00:00.000Z" })], [closed], BUILDS)).toMatchObject([
      { do: "reopen", number: 7, dropLabels: ["in-batch"] },
    ])
    // Merged but not shipped: the old code is still running.
    expect(planIssues([err({ lastSeen: "2026-12-23T15:00:00.000Z" })], [closed], ["2026-12-22T10:00:00.000Z"])).toEqual([])
    // A phone may hold the old page all day.
    expect(planIssues([err({ frontend: true, lastSeen: "2026-12-22T15:00:00.000Z" })], [closed], BUILDS)).toEqual([])
  })

  it("never refiles what someone closed as not planned", () => {
    const closed = issue(err(), { state: "closed", stateReason: "not_planned", closedAt: "2026-12-01T00:00:00.000Z" })
    expect(planIssues([err()], [closed], BUILDS)).toEqual([])
  })

  it("prefers the open issue when a fault has two", () => {
    const old = issue(err(), { number: 9, state: "closed", stateReason: "completed", closedAt: "2026-12-01T00:00:00.000Z" })
    for (const list of [[old, issue(err())], [issue(err()), old]]) expect(planIssues([err()], list, BUILDS)).toEqual([])
  })

  it("opens at most five a run, and stops at 25 open", () => {
    const many = Array.from({ length: 12 }, (_, i) => err({ key: key(i) }))
    expect(planIssues(many, [], BUILDS)).toHaveLength(5)
    const full = Array.from({ length: 24 }, (_, i) => issue(err({ key: key(100 + i) }), { number: i + 1 }))
    expect(planIssues(many, full, BUILDS)).toHaveLength(1)
  })

  it("keeps signed-out reports to two open issues, each marked as unproven", () => {
    const phones = Array.from({ length: 4 }, (_, i) => err({ key: key(i), trusted: false }))
    const steps = planIssues(phones, [], BUILDS)
    expect(steps).toHaveLength(2)
    expect((steps[0] as { body: string }).body).toContain("Reproduce it before changing any code")
    expect(planIssues(phones, phones.slice(0, 2).map((p, i) => issue(p, { number: i + 1 })), BUILDS)).toEqual([])
  })
})
