import { beforeEach, describe, expect, it, vi } from "vitest"

/**
 * Tickable how-to steps (the 9 am opening list inside "Set up kitchen"):
 * headings are not steps, a step's tick never counts as a task, and the task
 * ticks itself when the last step is ticked.
 */

const db = vi.hoisted(() => ({
  marks: [] as Array<{ id: string; itemId: string; itemText: string; done: boolean; crewName: string; at: Date }>,
}))

vi.mock("@/lib/prisma", () => ({
  prisma: {
    checkMark: {
      findFirst: vi.fn(async ({ where }: { where: { itemId: string } }) => {
        const rows = db.marks.filter((m) => m.itemId === where.itemId)
        const m = rows[rows.length - 1]
        return m ? { id: m.id, done: m.done, note: null, crewName: m.crewName, photoKey: null } : null
      }),
      findMany: vi.fn(async ({ where }: { where: { itemId: { in: string[] } } }) =>
        db.marks.filter((m) => where.itemId.in.includes(m.itemId)).map((m) => ({ itemId: m.itemId, done: m.done })),
      ),
      create: vi.fn(async ({ data }: { data: { itemId: string; itemText: string; done: boolean; crewName: string } }) => {
        db.marks.push({ id: `m${db.marks.length + 1}`, at: new Date(), ...data })
        return {}
      }),
    },
  },
}))
vi.mock("@/lib/rate-limit", () => ({ rateLimit: vi.fn(async () => null) }))
vi.mock("@/lib/checks/state-gate", () => ({ bumpChecksGen: vi.fn(async () => {}) }))
vi.mock("@/lib/blob", () => ({ isProductPhotoContentType: () => true, putCheckPhoto: vi.fn(), putCheckPhotoThumb: vi.fn() }))

const help = { en: ["# Turn on", "Turn on the main grill to 375°", "# Main grill", "Two trays of meat"], es: [], photos: [], ticks: true }
const item = { id: "setup", en: "Set up kitchen", es: null, photoRequired: false, help }
const view = {
  open: [{ kind: "MORNING", day: "2026-12-18", sections: [{ id: "k", en: "Kitchen", es: null, items: [item] }] }],
}
vi.mock("@/lib/checks/crew", () => ({
  findStoreByCode: vi.fn(async () => ({ id: "s1", accountId: "a1" })),
  loadCrewView: vi.fn(async () => view),
}))
vi.mock("@/lib/checks/marks", async (orig) => ({
  ...(await orig<typeof import("@/lib/checks/marks")>()),
  crewFromPass: vi.fn(async () => ({ id: "c1", name: "Ana R.", firstName: "Ana", kind: "MORNING", day: "2026-12-18" })),
}))

import { POST } from "@/app/api/checks/[code]/mark/route"
import { crewHelp, helpLines, isStepMark, readStepMarkId, stepMarkId, tickLinesFor, tickSteps } from "@/lib/checks/help"

function tick(itemId: string, done = true) {
  const form = new FormData()
  form.set("pass", "p")
  form.set("itemId", itemId)
  form.set("done", done ? "1" : "0")
  const req = new Request("http://x/api/checks/c/mark", { method: "POST", body: form })
  return POST(req as never, { params: Promise.resolve({ code: "c" }) })
}

describe("tickable steps: the list", () => {
  it("reads # lines as headings and numbers only the steps", () => {
    expect(helpLines(help.en)).toEqual([
      { head: "Turn on", k: null },
      { text: "Turn on the main grill to 375°", k: 0 },
      { head: "Main grill", k: null },
      { text: "Two trays of meat", k: 1 },
    ])
    expect(tickSteps(help.en)).toEqual(["Turn on the main grill to 375°", "Two trays of meat"])
  })

  it("turns ticks on only when the owner asked and there are steps to tick", () => {
    expect(crewHelp({ helpEn: "One\nTwo", helpTicks: true })?.ticks).toBe(true)
    expect(crewHelp({ helpEn: "One\nTwo", helpTicks: false })?.ticks).toBe(false)
    expect(crewHelp({ helpEn: "# Only a heading", helpTicks: true })?.ticks).toBe(false)
  })

  it("shows Spanish only when it lines up with the English steps", () => {
    const es = { ...help, es: ["# Encender", "Prende la plancha a 375°", "# Plancha", "Dos charolas de carne"] }
    expect(tickLinesFor(es, "es")[1]).toEqual({ text: "Prende la plancha a 375°", k: 0 })
    expect(tickLinesFor({ ...help, es: ["Solo una línea"] }, "es")[1]).toEqual({ text: "Turn on the main grill to 375°", k: 0 })
  })

  it("keeps step ids apart from task ids", () => {
    expect(stepMarkId("abc", 3)).toBe("abc#3")
    expect(readStepMarkId("abc#3")).toEqual({ itemId: "abc", k: 3 })
    expect(readStepMarkId("abc")).toBeNull()
    expect(isStepMark("abc#0")).toBe(true)
    expect(isStepMark("abc")).toBe(false)
  })
})

describe("tickable steps: the mark route", () => {
  beforeEach(() => {
    db.marks = []
  })

  it("saves a step tick on its own id, and ticks the task after the last step", async () => {
    expect((await tick("setup#0")).status).toBe(200)
    expect(db.marks.map((m) => [m.itemId, m.itemText, m.done])).toEqual([["setup#0", "Turn on the main grill to 375°", true]])

    expect((await tick("setup#1")).status).toBe(200)
    expect(db.marks.map((m) => [m.itemId, m.done, m.crewName])).toEqual([
      ["setup#0", true, "Ana R."],
      ["setup#1", true, "Ana R."],
      ["setup", true, "Ana R."],
    ])
  })

  it("does not tick the task while a step was unticked", async () => {
    await tick("setup#0")
    db.marks.push({ id: "x", itemId: "setup#0", itemText: "", done: false, crewName: "Ana R.", at: new Date() })
    await tick("setup#1")
    expect(db.marks.some((m) => m.itemId === "setup")).toBe(false)
  })

  it("refuses a step the list does not have", async () => {
    expect((await tick("setup#7")).status).toBe(409)
    expect(db.marks).toEqual([])
  })
})
