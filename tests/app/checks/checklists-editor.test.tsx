// @vitest-environment jsdom
/**
 * Store checks › Checklists, the redesigned editor: a tap on a task opens
 * it, "+ Type a new task" adds one, every change saves by itself once after
 * a quiet moment (one saveChecklist with the draft), a refused save keeps
 * the draft and offers Retry, and Hours & days edits reach the same save.
 *
 * The task editor (TaskPanel) is its own module and its own tests; here it
 * is a stand-in with a name box and Delete, enough to drive the page.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import type { ChecklistsData, EditorItem } from "@/lib/counter/adapters/checks"

const saveChecklist = vi.fn()
const removeChecklistSection = vi.fn()
const copyChecklistToOtherStores = vi.fn()
vi.mock("@/lib/counter/actions/checks", () => ({
  saveChecklist: (...a: unknown[]) => saveChecklist(...a),
  removeChecklistSection: (...a: unknown[]) => removeChecklistSection(...a),
  copyChecklistToOtherStores: (...a: unknown[]) => copyChecklistToOtherStores(...a),
}))
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
  usePathname: () => "/dashboard/checks/checklists",
  useSearchParams: () => new URLSearchParams(window.location.search),
}))
vi.mock("@/app/dashboard/(counter)/checks/checklists/task-panel", () => ({
  TaskPanel: ({ item, onChange, onRemove }: { item: EditorItem; onChange: (p: Partial<EditorItem>) => void; onRemove: () => void }) => (
    <div data-testid="task-panel">
      <input aria-label="Task name" value={item.en} onChange={(e) => onChange({ en: e.target.value })} />
      <button type="button" onClick={onRemove}>
        Delete task
      </button>
    </div>
  ),
}))

import { Editor } from "@/app/dashboard/(counter)/checks/checklists/editor"

const item = (id: string, en: string, extra: Partial<EditorItem> = {}): EditorItem => ({
  id,
  en,
  es: "",
  photoRequired: false,
  helpEn: "",
  helpEs: "",
  helpPhotos: [],
  helpTicks: false,
  ...extra,
})

const data = (): ChecklistsData => ({
  stores: [
    { id: "st_g", name: "Glendale" },
    { id: "st_h", name: "Hollywood" },
  ],
  store: { id: "st_g", name: "Glendale" },
  templates: [
    {
      kind: "MORNING",
      label: "Morning",
      opensAtMin: 540,
      submitFromMin: 990,
      dueAtMin: 1110,
      dueByWeekday: [],
      graceMin: 0,
      enabled: true,
      thanksgivingOff: false,
      thanksgivingOpensMin: null,
      thanksgivingDueMin: null,
      sections: [
        {
          id: "sec_k",
          nameEn: "Kitchen",
          nameEs: "Cocina",
          enabled: true,
          items: [
            item("it_setup", "Set up kitchen", { es: "Preparar la cocina", helpTicks: true, helpEn: "# Walk in\nLights on\nHood on\nGrill on" }),
            item("it_walkin", "Organize walk-in", { photoRequired: true }),
          ],
        },
      ],
    },
    {
      kind: "EVENING",
      label: "Night",
      opensAtMin: 960,
      submitFromMin: 960,
      dueAtMin: 1560,
      dueByWeekday: [],
      graceMin: 0,
      enabled: true,
      thanksgivingOff: false,
      thanksgivingOpensMin: null,
      thanksgivingDueMin: null,
      sections: [{ id: "sec_n", nameEn: "Close", nameEs: "", enabled: true, items: [item("it_lock", "Lock the door")] }],
    },
  ],
})

/** Past the editor's quiet moment (800 ms), with React's updates flushed. */
const quiet = () => act(() => vi.advanceTimersByTimeAsync(850))

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout"] })
  vi.clearAllMocks()
  window.history.replaceState(null, "", "/dashboard/checks/checklists")
  saveChecklist.mockResolvedValue({ ok: true, message: "Saved.", saved: [{ id: "sec_k", items: ["it_setup", "it_walkin"] }] })
})

afterEach(() => vi.useRealTimers())

describe("Checklists editor", () => {
  it("draws each task as one line with its chips", () => {
    render(<Editor data={data()} />)
    const setup = screen.getByRole("button", { name: /^Set up kitchen/ })
    expect(within(setup).getByText("3 steps")).toBeTruthy()
    expect(within(setup).getByText("EN · ES")).toBeTruthy()
    const walkin = screen.getByRole("button", { name: /^Organize walk-in/ })
    expect(within(walkin).getByText("Photo")).toBeTruthy()
    expect(within(walkin).getByText("No Spanish")).toBeTruthy()
    // The check cards say the hours and counts.
    expect(screen.getByRole("button", { name: /Morning.*Opens 9:00 am · submit 4:30 pm – 6:30 pm · 2 tasks · 1 photo/ })).toBeTruthy()
  })

  it("opens the picked task beside the list", async () => {
    render(<Editor data={data()} />)
    expect(screen.queryByTestId("task-panel")).toBeNull()
    fireEvent.click(screen.getByRole("button", { name: /^Organize walk-in/ }))
    const panel = await screen.findByTestId("task-panel")
    expect((within(panel).getByLabelText("Task name") as HTMLInputElement).value).toBe("Organize walk-in")
    expect(screen.getByRole("button", { name: /^Organize walk-in/ }).getAttribute("aria-pressed")).toBe("true")
  })

  it("adds a task typed into the section and saves it", async () => {
    render(<Editor data={data()} />)
    const box = screen.getByLabelText("New task in Kitchen")
    fireEvent.change(box, { target: { value: "Sweep floors" } })
    fireEvent.keyDown(box, { key: "Enter" })
    expect(screen.getByRole("button", { name: /^Sweep floors/ })).toBeTruthy()
    expect((box as HTMLInputElement).value).toBe("")
    await quiet()
    expect(saveChecklist).toHaveBeenCalledTimes(1)
    const sent = saveChecklist.mock.calls[0][0]
    expect(sent.sections[0].items.map((i: { en: string; id?: string }) => [i.en, i.id])).toEqual([
      ["Set up kitchen", "it_setup"],
      ["Organize walk-in", "it_walkin"],
      ["Sweep floors", undefined],
    ])
  })

  it("saves by itself once, a moment after the last keystroke, with the whole draft", async () => {
    render(<Editor data={data()} />)
    fireEvent.click(screen.getByRole("button", { name: /^Organize walk-in/ }))
    const name = within(await screen.findByTestId("task-panel")).getByLabelText("Task name")
    fireEvent.change(name, { target: { value: "Organize the" } })
    fireEvent.change(name, { target: { value: "Organize the walk-in" } })
    expect(saveChecklist).not.toHaveBeenCalled()
    expect(screen.getByRole("status").textContent).toBe("Saving…")
    await quiet()
    await quiet()
    expect(saveChecklist).toHaveBeenCalledTimes(1)
    const sent = saveChecklist.mock.calls[0][0]
    expect(sent).toMatchObject({ storeId: "st_g", kind: "MORNING", opensAtMin: 540, dueAtMin: 1110, graceMin: 0 })
    expect(sent.sections[0].items[1].en).toBe("Organize the walk-in")
    await waitFor(() => expect(screen.getByRole("status").textContent).toMatch(/^Saved/))
  })

  it("a refused save keeps the draft and offers Retry", async () => {
    saveChecklist.mockResolvedValue({ ok: false, error: "A task is too long. Keep it under 240 characters." })
    render(<Editor data={data()} />)
    fireEvent.click(screen.getByRole("button", { name: /^Organize walk-in/ }))
    const name = within(await screen.findByTestId("task-panel")).getByLabelText("Task name")
    fireEvent.change(name, { target: { value: "Organize walk-in and the dry store" } })
    await quiet()
    expect(screen.getByRole("status").textContent).toContain("Not saved: A task is too long.")
    expect(screen.getByRole("button", { name: /^Organize walk-in and the dry store/ })).toBeTruthy()
    saveChecklist.mockResolvedValue({ ok: true })
    fireEvent.click(screen.getByRole("button", { name: "Retry" }))
    await waitFor(() => expect(saveChecklist).toHaveBeenCalledTimes(2))
    expect(saveChecklist.mock.calls[1][0].sections[0].items[1].en).toBe("Organize walk-in and the dry store")
  })

  it("does not save a task left without a name, and says so by the row", async () => {
    render(<Editor data={data()} />)
    fireEvent.click(screen.getByRole("button", { name: /^Organize walk-in/ }))
    const name = within(await screen.findByTestId("task-panel")).getByLabelText("Task name")
    fireEvent.change(name, { target: { value: "" } })
    expect(screen.getByRole("button", { name: /^Name this task/ })).toBeTruthy()
    await quiet()
    expect(screen.getByRole("status").textContent).toBe("A task has no name yet. Name it and it saves.")
    expect(saveChecklist).not.toHaveBeenCalled()
  })

  it("Hours & days edits go out in the same save", async () => {
    render(<Editor data={data()} />)
    fireEvent.click(screen.getByRole("button", { name: "Hours & days" }))
    fireEvent.change(screen.getByLabelText("It closes itself at"), { target: { value: "19:00" } })
    await quiet()
    expect(saveChecklist).toHaveBeenCalledTimes(1)
    expect(saveChecklist.mock.calls[0][0]).toMatchObject({ kind: "MORNING", dueAtMin: 1140, submitFromMin: 990, opensAtMin: 540 })
    expect(screen.getByText(/submit 4:30 pm – 7:00 pm/)).toBeTruthy()
  })

  it("switching to Night shows Night's tasks and saves Night on its own", async () => {
    saveChecklist.mockResolvedValue({ ok: true })
    render(<Editor data={data()} />)
    fireEvent.click(screen.getByRole("button", { name: /^Night/ }))
    expect(screen.getByRole("button", { name: /^Lock the door/ })).toBeTruthy()
    expect(screen.queryByRole("button", { name: /^Organize walk-in/ })).toBeNull()
    fireEvent.click(screen.getByRole("switch", { name: "Night at Glendale: on" }))
    await quiet()
    expect(saveChecklist).toHaveBeenCalledTimes(1)
    expect(saveChecklist.mock.calls[0][0]).toMatchObject({ kind: "EVENING", enabled: false })
  })
})
