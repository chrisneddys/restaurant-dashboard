import { describe, expect, it } from "vitest"
import {
  activityFromTimeline,
  batchRefs,
  buildBoard,
  checksOf,
  columnFor,
  commitTickets,
  issueRefs,
  plainLabels,
  plainLine,
  robotFor,
  taskList,
  whatIsWrong,
  type BatchDetail,
  type GhIssue,
  type GhPull,
  approvalFor,
  mockLinks,
  bodyBlocks,
  commentsFromTimeline,
} from "@/lib/counter/agent-board"

const NOW = new Date("2026-12-14T09:00:00Z")

const issue = (n: number, labels: string[], extra: Partial<GhIssue> = {}): GhIssue => ({
  number: n,
  title: `Ticket ${n}`,
  body: "## What is wrong\nSomething.\n",
  state: "open",
  labels: labels.map((name) => ({ name })),
  created_at: "2026-12-11T19:55:00Z",
  ...extra,
})

const BATCH: GhPull = {
  number: 360,
  title: "Fixes batch 2026-12-12",
  state: "open",
  draft: false,
  created_at: "2026-12-12T04:44:49Z",
  head: { ref: "claude/auto-fix-batch-2026-12-12", sha: "b3c8050df859b7d8fcf664ad24e0d541454e7abb" },
  labels: [{ name: "auto-fix-batch" }],
  body: [
    "- fixes #355 — Phone: the store picker in the top bar now has a thumb-sized (44 px) tap area.",
    "- fixes #356 — Phone: section switcher links are now 44 px tall instead of 25 px.",
    "- part of #353 — Labor sync: after an outage, the scheduled Harri sync now catches each store up; if that catch-up fails it falls back to the normal 3 days.",
  ].join("\n"),
}

const commit = (sha: string, message: string) => ({ sha, commit: { message, author: { date: "2026-12-12T04:36:00Z" } } })

const detail = (checks: { status: string; conclusion: string | null }[]): Map<number, BatchDetail> =>
  new Map([
    [
      360,
      {
        detail: { mergeable: true, mergeable_state: "clean", additions: 157, deletions: 7, changed_files: 4, commits: 4 },
        commits: [
          commit("6ab2482aaaa", "Phone: store picker in the top bar gets a 44px tap area"),
          commit("3eaff56aaaa", "Phone: section switcher links are 44px tall"),
          commit("aa096cdaaaa", "Harri labor sync catches up after an outage instead of re-pulling only 3 days"),
          commit("b3c8050aaaa", "Harri sync: a failing catch-up falls back to the normal window"),
        ],
        checks,
      },
    ],
  ])

const PASSED = [
  { status: "completed", conclusion: "success" },
  { status: "completed", conclusion: "success" },
]

describe("dev team board: columns", () => {
  const ready = { open: true, readyToShip: true }
  const running = { open: true, readyToShip: false }

  it("maps open tickets by label and batch state", () => {
    expect(columnFor({ open: true, labels: ["auto-found"], closedAt: null }, null, NOW)).toBe("backlog")
    expect(columnFor({ open: true, labels: ["auto-found", "needs-owner-yes", "in-batch"] , closedAt: null }, ready, NOW)).toBe("blocked")
    expect(columnFor({ open: true, labels: ["design-idea"], closedAt: null }, null, NOW)).toBe("blocked")
    expect(columnFor({ open: true, labels: ["auto-found", "in-batch"], closedAt: null }, ready, NOW)).toBe("ready")
    expect(columnFor({ open: true, labels: ["auto-found", "in-batch"], closedAt: null }, running, NOW)).toBe("progress")
    // Its batch merged and the ticket stayed open (a part fix): nobody is on it.
    expect(columnFor({ open: true, labels: ["auto-found", "in-batch"], closedAt: null }, null, NOW)).toBe("backlog")
  })

  it("does not count the report-only e2e run against a batch", () => {
    expect(checksOf([{ name: "Unit tests", status: "completed", conclusion: "success" }, { name: "e2e", status: "completed", conclusion: "failure" }])).toEqual({ total: 1, passed: 1, pending: 0, failed: 0 })
  })

  it("shipped only when closed in the last 14 days and not dropped", () => {
    expect(columnFor({ open: false, labels: [], closedAt: "2026-12-10T00:00:00Z" }, null, NOW)).toBe("shipped")
    expect(columnFor({ open: false, labels: [], closedAt: "2026-11-20T00:00:00Z" }, null, NOW)).toBeNull()
    expect(columnFor({ open: false, labels: [], closedAt: "2026-12-10T00:00:00Z", stateReason: "not_planned" }, null, NOW)).toBeNull()
  })

  it("builds the board from GitHub's answers", () => {
    const issues = [
      issue(353, ["auto-found", "severity:high", "needs-owner-yes", "in-batch"], { body: "## What is wrong\nGap.\n\nSee also #370.\n- [x] Make the sync catch up\n- [ ] Fill in Dec 7 and Dec 8" }),
      issue(355, ["auto-found", "severity:medium", "in-batch", "frontend"], { title: "Phone: store picker in the top bar is a 23 px tall tap target" }),
      issue(356, ["auto-found", "severity:medium", "in-batch", "frontend"], { title: "Phone: section switcher links are 25 px tall" }),
      issue(358, ["frontend", "design-idea"]),
      issue(370, ["auto-found", "severity:medium"]),
      issue(372, ["cron-failure"]),
      issue(340, ["auto-found"], { state: "closed", closed_at: "2026-12-12T00:00:00Z" }),
      { ...issue(360, ["auto-fix-batch"]), pull_request: {} },
    ]
    const v = buildBoard({ issues, pulls: [BATCH], details: detail(PASSED), now: NOW })
    const col = Object.fromEntries(v.tickets.map((t) => [t.n, t.column]))
    expect(col).toEqual({ 353: "blocked", 355: "ready", 356: "ready", 358: "blocked", 370: "backlog", 340: "shipped" })
    // Ready tickets ship by themselves now; only the two blocked ones wait.
    expect(v.waitingOnYou).toBe(2)
    // A held batch puts its ready tickets back on the owner.
    const held = buildBoard({ issues, pulls: [{ ...BATCH, labels: [...(BATCH.labels ?? []), "hold-ship"] }], details: detail(PASSED), now: NOW })
    expect(held.batches[0].held).toBe(true)
    expect(held.waitingOnYou).toBe(4)

    const b = v.batches[0]
    expect(b).toMatchObject({ n: 360, checksWord: "2 of 2 checks passed", mergeWord: "No conflicts", readyToShip: true, stats: "4 commits, 4 files, +157 −7" })
    expect(b.tickets).toEqual([355, 356, 353])

    const t353 = v.tickets.find((t) => t.n === 353)!
    expect(t353).toMatchObject({ batch: 360, partial: true, related: [370], reporter: { id: "checker" }, assignee: { id: "fixer" } })
    expect(t353.commits).toEqual(["aa096cd", "b3c8050"])
    expect(t353.subtasks).toEqual([{ done: true, text: "Make the sync catch up" }, { done: false, text: "Fill in Dec 7 and Dec 8" }])
    expect(v.tickets.find((t) => t.n === 370)!.related).toEqual([353])
    expect(v.tickets.find((t) => t.n === 355)!.commits).toEqual(["6ab2482"])
    expect(v.tickets.find((t) => t.n === 358)!).toMatchObject({ kind: "idea", severity: "idea", reporter: { id: "page-checker" }, assignee: null })
  })

  it("a batch with a running or failed check is in progress, not ready", () => {
    const issues = [issue(355, ["auto-found", "in-batch"])]
    const pending = buildBoard({ issues, pulls: [BATCH], details: detail([{ status: "in_progress", conclusion: null }, ...PASSED]), now: NOW })
    expect(pending.tickets[0].column).toBe("progress")
    expect(pending.batches[0].checksWord).toBe("2 of 3 checks passed, 1 still running")
    const failed = buildBoard({ issues, pulls: [BATCH], details: detail([{ status: "completed", conclusion: "failure" }, ...PASSED]), now: NOW })
    expect(failed.tickets[0].column).toBe("progress")
    expect(failed.batches[0].checksTone).toBe("bad")
    const none = buildBoard({ issues, pulls: [BATCH], details: new Map(), now: NOW })
    expect(none.tickets[0].column).toBe("progress")
  })
})

describe("dev team board: links", () => {
  it("reads #n references, skipping pull requests and itself", () => {
    expect(issueRefs("closed #328, see #353 and PR #257 and #353 again; ours is #370", 370)).toEqual([328, 353])
    expect(issueRefs("https://x.y/#12 and a&#39; entity")).toEqual([])
  })

  it("reads what a batch fixes and what it fixes in part", () => {
    expect(batchRefs(BATCH.body!)).toEqual({ fixes: [355, 356], parts: [353] })
    expect(batchRefs("Closes #1. Resolved #2. Part of #1.")).toEqual({ fixes: [1, 2], parts: [] })
  })

  it("reads task lists", () => {
    expect(taskList("- [ ] one\n  * [X] **two**\n- not a task\n- [] nope")).toEqual([
      { done: false, text: "one" },
      { done: true, text: "two" },
    ])
  })

  it("links a commit by its own #n, else by clear shared words only", () => {
    const c = [
      { n: 1, text: "Phone: store picker in the top bar is too small" },
      { n: 2, text: "Labor sync catches up after an outage" },
    ]
    expect(commitTickets("Fix thing (#2)", c)).toEqual([2])
    expect(commitTickets("Phone: store picker in the top bar gets a tap area", c)).toEqual([1])
    expect(commitTickets("Tidy up", c)).toEqual([])
  })
})

describe("dev team board: words", () => {
  it("names the robot from the body, then the labels, else the Night checker", () => {
    expect(robotFor(["auto-found"], "Found by the page checker on Monday.").id).toBe("page-checker")
    expect(robotFor(["auto-found"], "found by weekly review").id).toBe("weekly-review")
    expect(robotFor(["auto-found", "frontend"], "").id).toBe("page-checker")
    expect(robotFor(["design-idea"], "").id).toBe("page-checker")
    expect(robotFor(["auto-found"], "").name).toBe("Night checker")
  })

  it("turns markdown and HTML into plain words", () => {
    expect(plainLine("**Bold** `code` [link](https://a.b) <img src=x onerror=alert(1)> see https://a.b/c")).toBe("Bold code link see (link)")
    const what = whatIsWrong("<!-- x -->\n## What is wrong\nFirst **part**.\n\nSecond part.\n\n## Evidence\n- not this")
    expect(what).toEqual(["First part.", "Second part."])
    expect(whatIsWrong("Just a line.")).toEqual(["Just a line."])
    expect(whatIsWrong(`## What is wrong\n${"word ".repeat(400)}`)[0].length).toBeLessThanOrEqual(701)
  })

  it("labels in plain words, severity left out", () => {
    expect(plainLabels(["auto-found", "severity:high", "needs-owner-yes", "in-batch", "frontend", "some_new-label"])).toEqual([
      "Needs your yes",
      "On a fix batch",
      "Pages",
      "Some new label",
    ])
  })

  it("activity from the timeline, in order and in plain words", () => {
    const lines = activityFromTimeline(
      [
        { event: "labeled", created_at: "2026-12-12T03:55:58Z", label: { name: "severity:high" } },
        { event: "labeled", created_at: "2026-12-12T03:55:58Z", label: { name: "needs-owner-yes" } },
        { event: "commented", created_at: "2026-12-12T04:37:12Z", body: "Fixer (2026-12-12): the code part is fixed." },
        { event: "labeled", created_at: "2026-12-12T04:37:13Z", label: { name: "in-batch" } },
        { event: "cross-referenced", created_at: "2026-12-12T04:44:50Z", source: { issue: { number: 360, title: "Fixes batch", pull_request: {} } } },
        { event: "closed", created_at: "2026-12-13T00:00:00Z" },
        { event: "subscribed", created_at: "2026-12-13T00:00:00Z" },
      ],
      { opened: "2026-12-12T03:55:57Z", reporter: { id: "checker", name: "Night checker", img: "" } },
    )
    expect(lines.map((l) => `${l.who}|${l.text}`)).toEqual([
      "Night checker|Opened the ticket.",
      "|Severity set to high.",
      "|Marked as waiting for your yes.",
      "Fixer|Commented: the code part is fixed.",
      "Fixer|Put the fix on a fix batch.",
      "|Named in pull request #360, “Fixes batch”.",
      "|Closed.",
    ])
  })
})

describe("dev team board: approving from the board", () => {
  it("a live-data ticket and an unasked idea can be approved, nothing else", () => {
    expect(approvalFor({ open: true, labels: ["auto-found", "needs-owner-yes"] })?.kind).toBe("write")
    expect(approvalFor({ open: true, labels: ["design-idea", "frontend"] })?.kind).toBe("idea")
    expect(approvalFor({ open: true, labels: ["design-idea", "auto-found"] })).toBeNull()
    expect(approvalFor({ open: true, labels: ["auto-found", "owner-approved"] })).toBeNull()
    expect(approvalFor({ open: false, labels: ["needs-owner-yes"] })).toBeNull()
  })

  it("an approved idea leaves Blocked on you", () => {
    const NOW = new Date("2026-12-16T12:00:00Z")
    expect(columnFor({ open: true, labels: ["design-idea"], closedAt: null }, null, NOW)).toBe("blocked")
    expect(columnFor({ open: true, labels: ["design-idea", "auto-found"], closedAt: null }, null, NOW)).toBe("backlog")
  })
})

describe("dev team board: mocks and the whole ticket", () => {
  it("finds Claude artifact links once each, and nothing else", () => {
    const body = "Idea. [Mock of the page](https://claude.ai/artifact/AbC123) and again https://claude.ai/artifact/AbC123, also http://claude.ai/artifact/plain, https://evil.example/claude.ai/artifact/x and https://claude.ai.evil.example/artifact/y"
    expect(mockLinks(body)).toEqual([{ label: "Mock of the page", url: "https://claude.ai/artifact/AbC123" }])
  })

  it("turns a body into text pieces and never passes HTML through", () => {
    const blocks = bodyBlocks("## What is wrong\nLabor is <b>missing</b> for [Dec 7](https://x.example).\n\n- [ ] Fill the gap\n- [x] Fix the sync\n\n```sql\nselect 1\n```\n<script>alert(1)</script>")
    expect(blocks).toEqual([
      { kind: "h", text: "What is wrong" },
      { kind: "p", text: "Labor is missing for Dec 7." },
      { kind: "li", text: "To do: Fill the gap" },
      { kind: "li", text: "Done: Fix the sync" },
      { kind: "code", text: "select 1" },
      { kind: "p", text: "alert(1)" },
    ])
  })

  it("reads a table as rows of cells and drops the agents' footer", () => {
    expect(bodyBlocks("| Vendor | Lines |\n|---|---|\n| Vitco | 6 |\n\n---\n_Generated by [Claude Code](https://claude.ai/code)_")).toEqual([
      { kind: "li", text: "Vendor, Lines" },
      { kind: "li", text: "Vitco, 6" },
    ])
  })

  it("reads comments out of the timeline, oldest first", () => {
    const got = commentsFromTimeline([
      { event: "commented", created_at: "2026-12-14T10:00:00Z", body: "Fixer (2026-12-14): done, see https://claude.ai/artifact/Zz9" },
      { event: "labeled", created_at: "2026-12-13T10:00:00Z", label: { name: "in-batch" } },
      { event: "commented", created_at: "2026-12-13T09:00:00Z", body: "Approved by the owner from the dashboard's dev team board." },
    ])
    expect(got.map((c) => c.who)).toEqual(["You", "Fixer"])
    expect(got[1].mocks).toEqual([{ label: "Mock", url: "https://claude.ai/artifact/Zz9" }])
  })
})
