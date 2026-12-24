// The Checklists editor's autosave, on its own: one save per check after a
// quiet moment, never two in flight for one check, the newest draft queued
// behind a running save, saved ids swapped in, a refusal keeps the draft,
// and a draft with a nameless task is not sent.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import type { EditorTemplate } from "@/lib/counter/adapters/checks-checklists"
import { createAutosave, type SaveAnswer } from "@/app/dashboard/(counter)/checks/checklists/autosave"
import { addItem, blankItem, missing, patchItem } from "@/app/dashboard/(counter)/checks/checklists/draft"

const tpl = (kind: "MORNING" | "EVENING" = "MORNING"): EditorTemplate => ({
  key: kind,
  storeId: "st",
  storeName: "Glendale",
  kind,
  label: kind === "MORNING" ? "Morning" : "Night",
  opensAtMin: 540,
  submitFromMin: 990,
  dueAtMin: 1110,
  dueByWeekday: [],
  graceMin: 0,
  enabled: true,
  thanksgivingOff: false,
  thanksgivingOpensMin: null,
  thanksgivingDueMin: null,
  christmasOff: false,
  christmasOpensMin: null,
  christmasDueMin: null,
  sections: [{ id: "sec_1", nameEn: "Kitchen", nameEs: "", enabled: true, items: [{ id: "it_1", en: "Sweep", es: "", photoRequired: false, helpEn: "", helpEs: "", helpPhotos: [], helpTicks: false }] }],
})

function setup(send: (d: EditorTemplate, known: string[]) => Promise<SaveAnswer>) {
  const statuses: string[] = []
  const drafts: EditorTemplate[] = []
  const saver = createAutosave({
    drafts: [tpl(), tpl("EVENING")],
    send,
    validate: missing,
    onDraft: (_k, d) => drafts.push(d),
    onStatus: (_k, s) => statuses.push(s.kind),
  })
  return { saver, statuses, drafts }
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe("autosave", () => {
  it("waits for a quiet moment, then sends the latest draft once", async () => {
    const send = vi.fn(async (_d: EditorTemplate) => ({ ok: true }) as SaveAnswer)
    const { saver } = setup(send)
    saver.edit("MORNING", patchItem(saver.draft("MORNING"), "it_1", { en: "Swe" }))
    await vi.advanceTimersByTimeAsync(400)
    saver.edit("MORNING", patchItem(saver.draft("MORNING"), "it_1", { en: "Sweep floors" }))
    await vi.advanceTimersByTimeAsync(799)
    expect(send).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(send).toHaveBeenCalledTimes(1)
    expect(send.mock.calls[0][0].sections[0].items[0].en).toBe("Sweep floors")
    expect(saver.dirty()).toBe(false)
  })

  it("never has two saves in flight for one check: the newest draft goes when the first answers", async () => {
    let answer: (a: SaveAnswer) => void = () => {}
    const send = vi.fn((_d: EditorTemplate) => new Promise<SaveAnswer>((r) => (answer = r)))
    const { saver } = setup(send)
    saver.edit("MORNING", patchItem(saver.draft("MORNING"), "it_1", { en: "A" }))
    await vi.advanceTimersByTimeAsync(800)
    expect(send).toHaveBeenCalledTimes(1)
    saver.edit("MORNING", patchItem(saver.draft("MORNING"), "it_1", { en: "B" }))
    saver.edit("MORNING", patchItem(saver.draft("MORNING"), "it_1", { en: "C" }))
    await vi.advanceTimersByTimeAsync(2000)
    expect(send).toHaveBeenCalledTimes(1)
    answer({ ok: true })
    await vi.advanceTimersByTimeAsync(0)
    expect(send).toHaveBeenCalledTimes(2)
    expect(send.mock.calls[1][0].sections[0].items[0].en).toBe("C")
  })

  it("swaps temporary ids for saved ones and keeps a keystroke made while saving", async () => {
    let answer: (a: SaveAnswer) => void = () => {}
    const send = vi.fn((_d: EditorTemplate) => new Promise<SaveAnswer>((r) => (answer = r)))
    const { saver } = setup(send)
    const item = blankItem("Mop")
    saver.edit("MORNING", addItem(saver.draft("MORNING"), "sec_1", item))
    await vi.advanceTimersByTimeAsync(800)
    saver.edit("MORNING", patchItem(saver.draft("MORNING"), item.id, { en: "Mop the floor" }))
    answer({ ok: true, saved: [{ id: "sec_1", items: ["it_1", "it_saved"] }] })
    await vi.advanceTimersByTimeAsync(0)
    const now = saver.draft("MORNING").sections[0].items[1]
    expect(now).toMatchObject({ id: "it_saved", en: "Mop the floor" })
    expect(saver.resolve(item.id)).toBe("it_saved")
  })

  it("a refused save keeps the draft and says why; Retry sends it again", async () => {
    const send = vi.fn(async (_d: EditorTemplate) => ({ ok: false, error: "A task is too long. Keep it under 240 characters." }) as SaveAnswer)
    const { saver } = setup(send)
    saver.edit("MORNING", patchItem(saver.draft("MORNING"), "it_1", { en: "x".repeat(300) }))
    await vi.advanceTimersByTimeAsync(800)
    expect(saver.status("MORNING")).toEqual({ kind: "error", error: "A task is too long. Keep it under 240 characters." })
    expect(saver.draft("MORNING").sections[0].items[0].en).toHaveLength(300)
    expect(saver.dirty()).toBe(true)
    await saver.retry("MORNING")
    expect(send).toHaveBeenCalledTimes(2)
  })

  it("does not send a draft with a nameless task; naming it sends it", async () => {
    const send = vi.fn(async (_d: EditorTemplate) => ({ ok: true }) as SaveAnswer)
    const { saver } = setup(send)
    saver.edit("MORNING", patchItem(saver.draft("MORNING"), "it_1", { en: "  " }))
    await vi.advanceTimersByTimeAsync(800)
    expect(send).not.toHaveBeenCalled()
    expect(saver.status("MORNING")).toEqual({ kind: "invalid", error: "A task has no name yet. Name it and it saves." })
    saver.edit("MORNING", patchItem(saver.draft("MORNING"), "it_1", { en: "Sweep" }))
    await vi.advanceTimersByTimeAsync(800)
    expect(send).toHaveBeenCalledTimes(1)
  })

  it("saves each check on its own", async () => {
    const send = vi.fn(async (_d: EditorTemplate) => ({ ok: true }) as SaveAnswer)
    const { saver } = setup(send)
    saver.edit("MORNING", patchItem(saver.draft("MORNING"), "it_1", { en: "M" }))
    saver.edit("EVENING", patchItem(saver.draft("EVENING"), "it_1", { en: "N" }))
    await vi.advanceTimersByTimeAsync(800)
    expect(send.mock.calls.map((c) => c[0].kind).sort()).toEqual(["EVENING", "MORNING"])
  })

  it("flush sends at once; settle resolves once everything is saved", async () => {
    const send = vi.fn(async (_d: EditorTemplate) => ({ ok: true }) as SaveAnswer)
    const { saver } = setup(send)
    saver.edit("MORNING", patchItem(saver.draft("MORNING"), "it_1", { en: "Now" }))
    const settled = saver.settle("MORNING")
    await vi.advanceTimersByTimeAsync(0)
    expect(send).toHaveBeenCalledTimes(1)
    await expect(settled).resolves.toBe(true)
  })
})

describe("ids the editor has been shown", () => {
  it("sends the loaded ids, then the ids each save answers with", async () => {
    const sent: string[][] = []
    const { saver } = setup(async (_d, known) => {
      sent.push(known)
      return { ok: true, saved: [{ id: "sec_1", items: ["it_1", "it_9"] }] }
    })
    const d = saver.draft("MORNING")
    saver.edit("MORNING", { ...d, enabled: !d.enabled })
    await vi.advanceTimersByTimeAsync(900)
    const d2 = saver.draft("MORNING")
    saver.edit("MORNING", { ...d2, enabled: !d2.enabled })
    await vi.advanceTimersByTimeAsync(900)
    expect(sent[0].sort()).toEqual(["it_1", "sec_1"])
    expect(sent[1].sort()).toEqual(["it_1", "it_9", "sec_1"])
  })
})

describe("several lists open at once", () => {
  it("leaving one list saves it at once, and an edit to another list is its own save", async () => {
    const send = vi.fn(async (_d: EditorTemplate, _known: string[]) => ({ ok: true }) as SaveAnswer)
    const { saver } = setup(send)
    saver.edit("MORNING", patchItem(saver.draft("MORNING"), "it_1", { en: "Sweep twice" }))
    saver.flush("MORNING")
    saver.edit("EVENING", patchItem(saver.draft("EVENING"), "it_1", { en: "Lock up" }))
    await vi.advanceTimersByTimeAsync(0)
    expect(send.mock.calls.map((c) => [c[0].key, c[0].sections[0].items[0].en])).toEqual([["MORNING", "Sweep twice"]])
    await vi.advanceTimersByTimeAsync(800)
    expect(send.mock.calls.map((c) => c[0].key)).toEqual(["MORNING", "EVENING"])
    expect(saver.dirty()).toBe(false)
  })

  it("a refusal on one list never holds the other back", async () => {
    const send = vi.fn(async (d: EditorTemplate) => (d.key === "MORNING" ? { ok: false, error: "No" } : { ok: true }) as SaveAnswer)
    const { saver } = setup(send)
    saver.edit("MORNING", patchItem(saver.draft("MORNING"), "it_1", { en: "A" }))
    saver.edit("EVENING", patchItem(saver.draft("EVENING"), "it_1", { en: "B" }))
    await vi.advanceTimersByTimeAsync(800)
    expect(saver.status("MORNING").kind).toBe("error")
    expect(saver.status("EVENING").kind).toBe("saved")
    expect(saver.draft("MORNING").sections[0].items[0].en).toBe("A")
  })

  it("a list replaced by a copy is not sent back, and its new rows count as shown", async () => {
    const send = vi.fn(async (_d: EditorTemplate, _known: string[]) => ({ ok: true }) as SaveAnswer)
    const { saver } = setup(send)
    const copied = { ...tpl("EVENING"), sections: [{ ...tpl().sections[0], id: "sec_9", items: [{ ...tpl().sections[0].items[0], id: "it_9" }] }] }
    saver.load("EVENING", copied)
    await vi.advanceTimersByTimeAsync(2000)
    expect(send).not.toHaveBeenCalled()
    saver.edit("EVENING", patchItem(saver.draft("EVENING"), "it_9", { en: "Z" }))
    await vi.advanceTimersByTimeAsync(800)
    expect(send.mock.calls[0][1]).toEqual(expect.arrayContaining(["sec_9", "it_9"]))
  })
})
