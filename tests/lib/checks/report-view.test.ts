import { beforeEach, describe, expect, it, vi } from "vitest"

/**
 * The Checks report's own read and its figures, held against the grid that
 * Today and History are drawn from: the same made-up month goes through both,
 * and every count has to agree.
 */

type Row = Record<string, unknown>
const { db, find } = vi.hoisted(() => {
  const db = { submissions: [] as Row[], marks: [] as Row[], starts: [] as Row[], closures: [] as Row[], pauses: [] as Row[], crew: [] as Row[], templates: [] as Row[], where: [] as unknown[] }
  type Where = { businessDate?: { gte: Date; lte: Date } }
  const find = (rows: () => Row[]) => async ({ where }: { where: Where }) => {
    db.where.push(where)
    const w = where.businessDate
    return rows().filter((r) => !w || ((r.businessDate as Date) >= w.gte && (r.businessDate as Date) <= w.lte))
  }
  return { db, find }
})

vi.mock("@/lib/prisma", () => ({
  prisma: {
    checkTemplate: { findMany: find(() => db.templates) },
    checkSubmission: { findMany: find(() => db.submissions) },
    checkMark: { findMany: find(() => db.marks) },
    checkStart: { findMany: find(() => db.starts) },
    checkClosure: { findMany: find(() => db.closures) },
    checkPause: { findMany: find(() => db.pauses) },
    checkMessage: { findMany: async () => [] },
    notBuying: { findMany: async (): Promise<unknown[]> => [] },
    checkRepeat: { findMany: vi.fn(async () => []) },
    crewMember: { findMany: find(() => db.crew) },
    $queryRaw: vi.fn(async (sql: TemplateStringsArray, ...args: unknown[]) => {
      db.where.push({ raw: args })
      const day = (r: Row) => (r.businessDate as Date).toISOString().slice(0, 10)
      if (sql.join("").includes("jsonb_path_query")) {
        const [, , start, from] = args as string[]
        return db.submissions.filter((r) => day(r) >= start && day(r) < from).map((r) => {
          const items = (r.content as { sections: Array<{ items: Array<{ done: boolean }> }> }).sections.flatMap((s) => s.items)
          return { ...r, day: day(r), total: items.length, done: items.filter((i) => i.done).length }
        })
      }
      const [, , , start, to, from] = args as string[]
      const saved = new Set(db.submissions.map((r) => `${r.storeId}${r.kind}${day(r)}`))
      return db.marks.filter((r) => day(r) >= start && day(r) <= to && (day(r) >= from || !saved.has(`${r.storeId}${r.kind}${day(r)}`))).map((r) => ({ ...r, day: day(r), photo: Boolean(r.photoKey) }))
    }),
  },
}))
const autoClose = vi.hoisted(() => vi.fn(async () => 0))
vi.mock("@/lib/checks/close", () => ({ AUTO_CLOSE_LOOKBACK_MS: 48 * 3600_000, autoCloseChecks: autoClose }))
vi.mock("@/lib/account-stores", () => ({
  getAccountStores: async () => [
    { id: "hw", name: "Chris N Eddy's - Hollywood", checkCode: "a", lifecycleStage: "open" },
    { id: "vn", name: "Chris N Eddy's - Van Nuys", checkCode: "b", lifecycleStage: "open" },
  ],
}))

import { loadCheckGrid } from "@/lib/checks/data"
import { checkReport } from "@/lib/checks/insights"
import { loadReport } from "@/lib/checks/report-load"
import { RANGES, reportSentence, reportView, taskKey, taskView, weekPanel, type ReportPayload } from "@/lib/checks/report-view"
import { addDays, laInstant } from "@/lib/checks/time"
import { getCheckTaskSectionPromises } from "@/lib/counter/adapters/check-task"

const TO = "2026-12-20" // a Sunday
const NOW = laInstant(TO, 20 * 60) // 8 pm: the morning check is finished, the night one is open
const KIND = ["MORNING", "EVENING"] as const
const WINDOW = { submitFromMin: null, dueByWeekday: [], graceMin: 30, thanksgivingOff: true, thanksgivingOpensMin: null, thanksgivingDueMin: null, christmasOff: false, christmasOpensMin: null, christmasDueMin: null }
const HOURS = { MORNING: { opensAtMin: 540, dueAtMin: 960 }, EVENING: { opensAtMin: 1020, dueAtMin: 1500 } }
// "Floors mopped" is on the night list twice, in two sections.
const LIST = {
  MORNING: [["Prep", ["Grill on", "Lettuce cut"]]],
  EVENING: [["Kitchen", ["Fryer oil filtered", "Floors mopped"]], ["Front", ["Floors mopped", "Tables wiped"]]],
} as const
const CREW = {
  hw: [["c-ana", "Ana", "Martinez", 1], ["c-jose", "Jose", "Ramirez", 2]],
  vn: [["c-luis", "Luis", "Gomez", 3], ["c-ana2", "Ana", "Martinez", 1]],
} as const
const short = (s: "hw" | "vn", i: number) => `${CREW[s][i][1]} ${CREW[s][i][2][0]}.`

type Plan = { miss?: string[]; never?: boolean; late?: boolean; none?: boolean; noRecord?: string[]; redo?: string; rush?: boolean; note?: string }
/** What went differently, by "daysAgo store kind". Everything else was all done on time. */
const PLAN: Record<string, Plan> = {
  "0 hw EVENING": { none: true },
  "0 vn EVENING": { none: true },
  "1 hw EVENING": { miss: ["Fryer oil filtered"] },
  "3 hw EVENING": { miss: ["Fryer oil filtered", "Tables wiped"], note: "Machine is jammed" },
  "4 vn EVENING": { late: true },
  "7 hw EVENING": { never: true },
  "8 vn MORNING": { redo: "Lettuce cut" },
  "9 vn MORNING": { rush: true },
  "10 vn EVENING": { none: true }, // closed that day
  "17 hw EVENING": { miss: ["Fryer oil filtered"] },
  "25 hw MORNING": { noRecord: ["Grill on"] },
  "35 vn EVENING": { miss: ["Tables wiped"] },
  "40 hw MORNING": { noRecord: ["Grill on"] },
  "45 hw EVENING": { never: true },
}

function build() {
  for (const k of ["submissions", "marks", "starts", "closures", "pauses", "crew", "templates", "where"] as const) db[k] = []
  for (const s of ["hw", "vn"] as const) {
    for (const [id, firstName, lastName, harriUserId] of CREW[s]) db.crew.push({ id, storeId: s, firstName, lastName, harriUserId })
    for (const kind of KIND) {
      const sections = LIST[kind].map(([nameEn, items], a) => ({ nameEn, items: items.map((textEn, b) => ({ id: `${s}-${kind}-${a}${b}`, textEn, photoRequired: textEn === "Tables wiped" })), _count: { items: items.length } }))
      db.templates.push({ id: `${s}${kind}`, storeId: s, kind, enabled: true, createdAt: new Date("2026-01-01"), ...WINDOW, ...HOURS[kind], sections })
      for (let d = 0; d < 60; d += 1) {
        const day = addDays(TO, -d)
        const plan = PLAN[`${d} ${s} ${kind}`] ?? {}
        if (plan.none || (day === "2026-11-26")) continue
        const businessDate = new Date(`${day}T00:00:00Z`)
        const start = plan.late ? HOURS[kind].dueAtMin - 2 : 600 + (kind === "EVENING" ? 480 : 0)
        let n = 0
        const content = {
          sections: LIST[kind].map(([name, items], a) => ({
            name, photoRequired: false,
            items: items.map((text, b) => {
              const itemId = `${s}-${kind}-${a}${b}`
              const missed = plan.never || plan.miss?.includes(text) || plan.redo === text || (plan.noRecord && !plan.noRecord.includes(text))
              const who = (n + d) % 2
              const at = laInstant(day, start + n * (plan.rush ? 0 : 10))
              n += 1
              if (!missed || plan.redo === text) {
                db.marks.push({ id: `m${db.marks.length}`, storeId: s, kind, businessDate, itemId, itemText: text, sectionName: name, done: true, note: null, crewName: short(s, who), crewMemberId: CREW[s][who][0], at, photoKey: null, photoPurgedAt: null, review: plan.redo === text ? "redo" : null, reviewNote: plan.redo === text ? "Cut it smaller" : null })
              }
              return missed ? { itemId, text, done: false, flag: null, by: null, at: null } : { itemId, text, done: true, flag: plan.note && text === "Floors mopped" && a === 0 ? plan.note : null, by: short(s, who), at: at.toISOString() }
            }),
          })),
        }
        if (plan.rush) for (let i = 0; i < 6; i += 1) db.marks.push({ ...db.marks.at(-1), id: `r${i}`, itemId: `extra${i}`, at: laInstant(day, 600) })
        if (plan.noRecord) continue
        db.submissions.push({ id: `${s}${kind}${day}`, storeId: s, kind, businessDate, crewName: short(s, 0), submittedAt: laInstant(day, start + 60), startedAt: null, lateMinutes: plan.late ? 28 : 0, flaggedCount: 0, autoClosed: Boolean(plan.miss || plan.never), content, photos: [] })
      }
    }
  }
  db.closures.push({ storeId: "vn", businessDate: new Date(`${addDays(TO, -10)}T00:00:00Z`) })
  db.starts.push({ storeId: "hw", kind: "EVENING", businessDate: new Date(`${addDays(TO, -45)}T00:00:00Z`), crewMemberId: "c-jose", startedAt: NOW, crewMember: { firstName: "Jose", lastName: "Ramirez" } })
}

const load = (days = 30, priorDays = 30) => loadReport({ accountId: "acc", to: TO, days, priorDays, now: NOW })
const key = (p: ReportPayload, text: string, store = "hw") => taskKey(p, p.tasks.findIndex((t) => t.text === text && p.stores[t.s].id === store))

beforeEach(() => {
  build()
  autoClose.mockClear()
})

describe("the report against the grid Today and History use", () => {
  it("counts the same checks, tasks, shares and people for every range and store", async () => {
    const { payload } = await load()
    const grid = await loadCheckGrid({ accountId: "acc", fromDay: addDays(TO, -59), toDay: TO, now: NOW })
    for (const range of RANGES) {
      for (const store of ["", "hw", "vn"]) {
        const g = grid.filter((s) => !store || s.id === store)
        const span = (back: number) => Array.from({ length: range }, (_, i) => addDays(TO, -back - i))
        const was = checkReport(g, span(0))
        const v = reportView(payload, range, store)
        expect(v.share, `${range} ${store}`).toEqual({ done: was.share!.done, of: was.share!.total, pct: was.share!.pct })
        expect(v.prev).toBe(checkReport(g, span(range)).share!.pct)
        expect(v.numbers).toEqual({ ...was.checks, rushed: was.rushed, sentBack: was.photosSentBack })
        expect(v.crew.reduce((n, c) => n + c.tasks, 0)).toBe(was.people.reduce((n, c) => n + c.tasks, 0))
        for (const w of was.weekdays) for (const d of w.days) {
          const c = v.week.find((x) => x.k === KIND.indexOf(w.kind as "MORNING") && x.weekday === d.weekday)!
          expect([c.checks.length, c.of === 0 ? null : Math.round(((c.of - c.left) / c.of) * 100)]).toEqual([d.checks, d.pct])
        }
        // The old list puts two tasks with the same words together, and lists a never-opened check's tasks one by one.
        for (const r of v.rows) {
          if (r.task === null || r.title === "Floors mopped") continue
          const m = was.mostMissed.find((x) => x.item === r.title && x.store === r.storeName)!
          expect([r.n, r.of]).toEqual([m.missed, m.of])
        }
      }
    }
  })

  it("filters every read by the account, and closes a check that just ended before counting it", async () => {
    await load()
    for (const w of db.where) expect(JSON.stringify(w)).toContain("acc")
    expect(autoClose).not.toHaveBeenCalled()
    db.submissions = db.submissions.filter((r) => r.id !== `hwMORNING${TO}`)
    await load()
    expect(autoClose).toHaveBeenCalled()
  })
})

describe("what the page says", () => {
  it("lists a never-opened check once, not task by task, and still counts it against a task that slips", async () => {
    const { payload } = await load()
    const v = reportView(payload, 30, "")
    expect(v.rows.map((r) => [r.title, r.sub, r.n])).toEqual([
      ["Fryer oil filtered", "Hollywood · Night", 4],
      ["Tables wiped", "Hollywood · Night", 2],
      ["Never opened", "Hollywood · Night, all 4 tasks", 1],
      ["Never sent", "Hollywood · Morning", 1],
      ["Lettuce cut", "Van Nuys · Morning", 1],
    ])
    expect(reportSentence(payload, v).point).toBe("Fryer oil filtered slips most at Hollywood: 4 of 28 nights.")
  })

  it("says nothing was missed over a clean range, and names the check that ran late", async () => {
    const { payload } = await load()
    const v = reportView(payload, 7, "vn")
    expect(v.rows).toEqual([])
    expect(reportSentence(payload, v).point).toBe("Nothing was missed at Van Nuys.")
    expect(v.lastLate).toMatchObject({ title: "Van Nuys Night", storeId: "vn", kind: "EVENING" })
  })

  it("puts one person at two stores on one row, by their crew record", async () => {
    const { payload } = await load()
    const ana = reportView(payload, 30, "").crew.filter((c) => c.name === "Ana M.")
    expect(ana).toHaveLength(1)
    expect(ana[0].stores).toBe("Hollywood and Van Nuys")
    expect(reportView(payload, 30, "vn").crew.map((c) => c.stores)).toEqual(["Van Nuys", "Van Nuys"])
  })

  it("picks the weekday that slips most and says where", async () => {
    const { payload } = await load()
    const v = reportView(payload, 30, "")
    const w = weekPanel(payload, v, v.worst)
    expect([w.title, w.left, w.where]).toEqual(["Sunday night", 4, "All 4 were at Hollywood."])
    expect(w.dates.filter((d) => d.left > 0)).toHaveLength(1)
  })
})

describe("one task", () => {
  it("shows its last 14 finished nights and opens on the last one it was missed", async () => {
    const { payload } = await load()
    const t = taskView(payload, key(payload, "Fryer oil filtered"), 30)!
    // Tonight's check is still open, so the tiles end last night.
    expect([t.days.length, t.days.at(-1)!.day, t.done, t.n, t.of]).toEqual([14, addDays(TO, -1), 11, 4, 28])
    expect(t.open).toBe(addDays(TO, -1))
    expect(t.days.at(-1)).toMatchObject({ tone: "no", what: "Not done", note: "Ana M. and Jose R. worked that check." })
    expect(t.days.find((d) => d.day === addDays(TO, -7))).toMatchObject({ tone: "no", what: "Nobody opened the check" })
    expect(t.days.find((d) => d.day === addDays(TO, -2))!.what).toMatch(/^Done 6:00 pm by /)
    expect(t.usual).toBe("6:00 pm")
  })

  it("says a photo was sent back, a store was closed, and which tasks ask for a photo", async () => {
    const { payload } = await load()
    const back = taskView(payload, key(payload, "Lettuce cut", "vn"), 30)!
    expect(back.days.find((d) => d.day === addDays(TO, -8))).toMatchObject({ what: "Photo sent back", note: "You wrote: Cut it smaller" })
    const tables = taskView(payload, key(payload, "Tables wiped", "vn"), 30)!
    expect(tables.photo).toBe(true)
    expect(tables.days.find((d) => d.day === addDays(TO, -10))).toMatchObject({ tone: "off", what: "Store closed" })
  })

  it("finds a task by its id or by words it used to have, and keeps two with the same words apart", async () => {
    for (const s of db.submissions.filter((r) => r.kind === "MORNING")) {
      const i = (s.content as { sections: Array<{ items: Array<{ text: string }> }> }).sections[0].items[0]
      if ((s.businessDate as Date) < new Date("2026-12-10")) i.text = "Turn on the grill"
    }
    const { payload, find } = await load()
    expect(find("hw", "MORNING", "Turn on the grill")).toBe(find("hw", "MORNING", "hw-MORNING-00"))
    expect(payload.tasks[find("hw", "MORNING", "Turn on the grill")!].text).toBe("Grill on")
    expect(find("hw", "MORNING", "nothing like it")).toBeNull()
    expect(find("hw", "EVENING", "hw-EVENING-01")).not.toBe(find("hw", "EVENING", "hw-EVENING-10"))
  })
})

describe("the one-task page", () => {
  const open = async (over: Partial<Parameters<typeof getCheckTaskSectionPromises>[0]>) => {
    const r = await getCheckTaskSectionPromises({ accountId: "acc", storeId: "hw", kind: "EVENING", item: "Fryer oil filtered", day: null, now: NOW, ...over }).task
    return r.status === "ready" ? r.data : r.status
  }
  it("ends on the last finished check, and opens on the day a link asked for", async () => {
    expect(await open({ day: addDays(TO, -3) })).toMatchObject({ until: null, task: { n: 3, of: 14, open: addDays(TO, -3) } })
  })
  it("ends its two weeks on an older day a link asked for", async () => {
    const d = await open({ day: addDays(TO, -17) })
    expect(d).toMatchObject({ until: "Thu Dec 3", task: { open: addDays(TO, -17), n: 1 } })
  })
  it("is empty for a task nobody knows or a check that isn't one", async () => {
    expect(await open({ item: "gone" })).toBe("empty")
    expect(await open({ kind: "LUNCH" })).toBe("empty")
  })
})
