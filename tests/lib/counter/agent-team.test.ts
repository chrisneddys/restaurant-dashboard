import { describe, expect, it } from "vitest"
import { agentTeamView, nextRun, parseAgentStatus, statusFromIssueBody, AGENTS } from "@/lib/counter/agent-team"

const NOW = new Date("2026-12-12T03:30:00Z") // Fri 11 Dec, 7:30 PM Pacific

const body = (json: unknown) => `intro\n<!-- agent-status:start -->\n\`\`\`json\n${JSON.stringify(json)}\n\`\`\`\n<!-- agent-status:end -->\n`

describe("agent team status", () => {
  it("before any run: true zeros, every floor clean, no feed", () => {
    const v = agentTeamView(statusFromIssueBody(body({ updated: "2026-12-12T03:10:00Z", agents: {}, runs: [] })), [], NOW)
    expect([v.found30, v.fixed30, v.waiting]).toEqual([0, 0, 0])
    expect(v.daysSinceRelease).toBeNull()
    expect(v.floors.every((f) => f.health === "clean")).toBe(true)
    expect(v.feed).toEqual([])
    expect(v.answer).toMatch(/No agent has run yet/)
  })

  it("open and urgent floors, fixed problems close them", () => {
    const s = parseAgentStatus({
      agents: { checker: { state: "running", areas: ["jobs"] } },
      runs: [
        { agent: "fixer", end: "2026-12-11T12:00:00Z", fixedItems: [{ n: 2, title: "b" }], pr: 9 },
        { agent: "checker", end: "2026-12-10T12:00:00Z", found: [
          { n: 1, title: "Invoice sync stuck", area: "jobs", severity: "high" },
          { n: 2, title: "b", area: "frontend", severity: "low" },
          { n: 3, title: "c", area: "queries" },
        ] },
      ],
      waitingForYes: 2,
    })
    const v = agentTeamView(s, ["2026-12-11T02:57:00Z"], NOW)
    const h = Object.fromEntries(v.floors.map((f) => [f.id, f.health]))
    expect(h).toMatchObject({ jobs: "urgent", frontend: "clean", queries: "open", code: "clean" })
    expect([v.found30, v.fixed30, v.waiting, v.daysSinceRelease]).toEqual([3, 1, 2, 1])
    expect(v.agents.find((a) => a.id === "checker")!.checking).toEqual(["jobs"])
    expect(v.feed[0]).toMatchObject({ kind: "fixed", issue: 2, pr: 9 })
    expect(v.answer).toBe("Night checker is working now.")
  })

  it("accepts the short form and drops junk", () => {
    const s = parseAgentStatus({ runs: [{ agent: "checker", end: "2026-12-10T12:00:00Z", areas: ["jobs", "nope"], issues: [5, "x"], fixed: [7] }], waitingForYes: -3 })
    expect(s.runs[0].areas).toEqual(["jobs"])
    expect(s.runs[0].found.map((f) => f.n)).toEqual([5, null])
    expect(s.runs[0].fixed[0].n).toBe(7)
    expect(s.waitingForYes).toBe(0)
  })

  it("a missing status block is an error, not zeros", () => {
    expect(() => statusFromIssueBody("no block here")).toThrow()
  })

  it("says the fixer runs every day, and works its next run out from that", () => {
    const fixer = AGENTS.find((a) => a.id === "fixer")!
    expect(fixer.when).toBe("Every day, 4:41 AM")
    expect(nextRun(fixer.sched, NOW)!.getTime() - NOW.getTime()).toBeLessThanOrEqual(86_400_000)
  })

  it("next run is the Pacific schedule", () => {
    const t = nextRun(AGENTS[0].sched, NOW)!
    expect(t.toISOString()).toBe("2026-12-12T11:47:00.000Z")
  })
})
