// @vitest-environment jsdom
/**
 * Store checks › Checklists: every store's lists at once, a task opened in
 * place, one save a moment after the last edit, Undo on every removal, and
 * nothing lost when moving between lists. The open task is a stand-in here;
 * tests/components/checks-task-panel.test.tsx covers the real one.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { listKey } from "@/lib/checks/list-key"
import type { ChecklistsData, EditorItem, EditorSection, EditorTemplate } from "@/lib/counter/adapters/checks-checklists"


vi.mock("@/styles/counter-checks-repeat.css", () => ({}))
vi.mock("@/styles/counter-checks-kit.css", () => ({}))
vi.mock("@/styles/counter-checklists.css", () => ({}))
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

const list = (storeId: string, storeName: string, kind: "MORNING" | "EVENING", sections: EditorSection[]): EditorTemplate => ({
  key: listKey(storeId, kind),
  storeId,
  storeName,
  kind,
  label: kind === "MORNING" ? "Morning" : "Night",
  opensAtMin: kind === "MORNING" ? 540 : 1050,
  submitFromMin: kind === "MORNING" ? 990 : 1470,
  dueAtMin: kind === "MORNING" ? 1110 : 1560,
  dueByWeekday: [],
  graceMin: 0,
  enabled: true,
  thanksgivingOff: false,
  thanksgivingOpensMin: null,
  thanksgivingDueMin: null,
  christmasOff: false,
  christmasOpensMin: null,
  christmasDueMin: null,
  sections,
})
const sec = (id: string, nameEn: string, items: EditorItem[]): EditorSection => ({ id, nameEn, nameEs: "", enabled: true, items })

const data = (): ChecklistsData => ({
  today: "2026-12-24",
  repeats: [],
  stores: [
    { id: "g", name: "Glendale" },
    { id: "h", name: "Hollywood" },
  ],
  lists: [
    list("g", "Glendale", "EVENING", [
      sec("sec_k", "Kitchen", [item("it_setup", "Set up kitchen", { es: "Preparar la cocina", helpTicks: true, helpEn: "# Walk in\nLights on\nHood on\nGrill on" }), item("it_walkin", "Organize walk-in", { photoRequired: true })]),
      sec("sec_f", "Front", [item("it_doors", "Wipe doors")]),
    ]),
    list("g", "Glendale", "MORNING", [sec("sec_m", "Open", [item("it_lights", "Lights on")])]),
    list("h", "Hollywood", "EVENING", [sec("sec_h", "Close", [item("it_lock", "Lock the door")])]),
    list("h", "Hollywood", "MORNING", [sec("sec_hm", "Open", [item("it_hm", "Unlock")])]),
  ],
})
/** The task list and the ⋯ menu are files of their own: drawn once they are in. */
const show = async () => {
  render(<Editor data={data()} phone={false} />)
  await act(() => vi.dynamicImportSettled())
}
const row = (name: RegExp) => screen.getByRole("button", { name })
const said = () => document.querySelector(".ckk-say")?.textContent ?? ""
const saveWord = () => document.querySelector(".cle-save")?.textContent
const undo = () => fireEvent.click(screen.getByRole("button", { name: "Undo" }))
const more = async (name: string, what: string | RegExp) => {
  fireEvent.click(screen.getByRole("button", { name }))
  await act(() => vi.dynamicImportSettled())
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: what }))
}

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
  it("lists every store's checks, each task on one line with its marks", async () => {
    await show()
    expect(screen.getAllByRole("switch").map((x) => x.getAttribute("aria-label"))).toEqual(["Glendale Night", "Glendale Morning", "Hollywood Night", "Hollywood Morning"])
    expect(within(row(/^Set up kitchen/)).getByText("3 steps")).toBeTruthy()
    const walkin = row(/^Organize walk-in/)
    expect(within(walkin).getByLabelText("Photo required")).toBeTruthy()
    expect(within(walkin).getByText("No Spanish")).toBeTruthy()
    expect(screen.getByText("All 4 checks are on.")).toBeTruthy()
  })

  it("opens a task in place, and only one", async () => {
    await show()
    fireEvent.click(row(/^Organize walk-in/))
    const panel = await screen.findByTestId("task-panel")
    expect((within(panel).getByLabelText("Task name") as HTMLInputElement).value).toBe("Organize walk-in")
    expect(row(/^Organize walk-in/).getAttribute("aria-expanded")).toBe("true")
    fireEvent.click(row(/^Set up kitchen/))
    expect(screen.getAllByTestId("task-panel")).toHaveLength(1)
  })

  it("adds a task typed into the section and saves it", async () => {
    await show()
    const box = screen.getByLabelText("Add a task to Kitchen")
    fireEvent.change(box, { target: { value: "Sweep floors" } })
    fireEvent.keyDown(box, { key: "Enter" })
    expect(row(/^Sweep floors/)).toBeTruthy()
    expect((box as HTMLInputElement).value).toBe("")
    await quiet()
    expect(saveChecklist).toHaveBeenCalledTimes(1)
    expect(saveChecklist.mock.calls[0][0].sections[0].items.map((i: { en: string; id?: string }) => [i.en, i.id])).toEqual([
      ["Set up kitchen", "it_setup"],
      ["Organize walk-in", "it_walkin"],
      ["Sweep floors", undefined],
    ])
  })

  it("a refused save keeps the draft, says why, and tries again", async () => {
    saveChecklist.mockResolvedValue({ ok: false, error: "A task is too long." })
    await show()
    fireEvent.click(row(/^Organize walk-in/))
    const name = within(await screen.findByTestId("task-panel")).getByLabelText("Task name")
    fireEvent.change(name, { target: { value: "Organize the store" } })
    expect(saveWord()).toBe("Saving")
    await quiet()
    expect(screen.getByRole("alert").textContent).toContain("A task is too long.")
    expect(row(/^Organize the store/)).toBeTruthy()
    saveChecklist.mockResolvedValue({ ok: true })
    fireEvent.click(screen.getByRole("button", { name: "Try again" }))
    await waitFor(() => expect(saveWord()).toBe("Saved"))
    expect(saveChecklist.mock.calls[1][0].sections[0].items[1].en).toBe("Organize the store")
  })

  it("does not save a task left without a name, and says so", async () => {
    await show()
    fireEvent.click(row(/^Organize walk-in/))
    fireEvent.change(within(await screen.findByTestId("task-panel")).getByLabelText("Task name"), { target: { value: "" } })
    expect(row(/^Name this task/)).toBeTruthy()
    await quiet()
    expect(screen.getByRole("alert").textContent).toBe("A task has no name yet. Name it and it saves.")
    expect(saveChecklist).not.toHaveBeenCalled()
  })

  it("going to another list saves the one left behind straight away", async () => {
    saveChecklist.mockResolvedValue({ ok: true })
    await show()
    fireEvent.click(row(/^Organize walk-in/))
    fireEvent.change(within(await screen.findByTestId("task-panel")).getByLabelText("Task name"), { target: { value: "Tidy walk-in" } })
    fireEvent.click(screen.getAllByRole("button", { name: /^Night/ })[1])
    expect(row(/^Lock the door/)).toBeTruthy()
    await act(async () => {})
    expect(saveChecklist).toHaveBeenCalledTimes(1)
    expect(saveChecklist.mock.calls[0][0]).toMatchObject({ storeId: "g", kind: "EVENING" })
    fireEvent.click(screen.getAllByRole("button", { name: /^Night/ })[0])
    expect(row(/^Tidy walk-in/)).toBeTruthy()
    expect(window.location.search).toBe("?list=g-night")
  })

  it("Remove offers Undo, which puts the task back in its place", async () => {
    await show()
    await more("More for Set up kitchen", "Remove")
    await act(() => vi.advanceTimersByTimeAsync(250))
    expect(screen.queryByRole("button", { name: /^Set up kitchen/ })).toBeNull()
    expect(said()).toContain("Removed Set up kitchen")
    undo()
    await quiet()
    expect(saveChecklist.mock.calls.at(-1)![0].sections[0].items.map((i: { id: string }) => i.id)).toEqual(["it_setup", "it_walkin"])
  })

  it("the row menu moves a task to another section", async () => {
    await show()
    await more("More for Set up kitchen", "Move to Front")
    await quiet()
    expect(saveChecklist.mock.calls[0][0].sections.map((s: { items: { id: string }[] }) => s.items.map((i) => i.id))).toEqual([["it_walkin"], ["it_doors", "it_setup"]])
  })

  it("a switch in the list turns that check off at once, with Undo, whichever list is open", async () => {
    saveChecklist.mockResolvedValue({ ok: true })
    await show()
    const sw = screen.getByRole("switch", { name: "Hollywood Morning" })
    fireEvent.click(sw)
    expect(sw.getAttribute("aria-checked")).toBe("false")
    await waitFor(() => expect(saveChecklist).toHaveBeenCalledTimes(1))
    expect(saveChecklist.mock.calls[0][0]).toMatchObject({ storeId: "h", kind: "MORNING", enabled: false })
    expect(screen.getByText("3 of 4 checks are on.")).toBeTruthy()
    undo()
    await waitFor(() => expect(saveChecklist).toHaveBeenCalledTimes(2))
    expect(saveChecklist.mock.calls[1][0]).toMatchObject({ storeId: "h", enabled: true })
  })

  it("a switch that can't be saved goes back and says why", async () => {
    saveChecklist.mockResolvedValue({ ok: false, error: "Switch a section on first." })
    await show()
    const sw = screen.getByRole("switch", { name: "Hollywood Morning" })
    fireEvent.click(sw)
    await waitFor(() => expect(said()).toContain("Switch a section on first."))
    expect(sw.getAttribute("aria-checked")).toBe("true")
  })

  it("Hours & days edits go out in the same save, Christmas included", async () => {
    await show()
    fireEvent.click(screen.getByRole("button", { name: "Hours & days" }))
    fireEvent.click(await screen.findByRole("button", { name: "Closes itself at, 15 minutes later" }))
    expect(screen.getByText("Tomorrow, Dec 25")).toBeTruthy()
    fireEvent.click(within(screen.getByRole("group", { name: "Christmas" })).getByRole("button", { name: "Off" }))
    await quiet()
    expect(saveChecklist).toHaveBeenCalledTimes(1)
    expect(saveChecklist.mock.calls[0][0]).toMatchObject({ kind: "EVENING", dueAtMin: 1575, christmasOff: true, christmasDueMin: null, thanksgivingOff: false })
  })

  it("Copy says what is lost, shows the other store its new list, and Undo saves the old one back", async () => {
    copyChecklistToOtherStores.mockResolvedValue({
      ok: true,
      copied: [{ storeId: "h", saved: [{ id: "n1", items: ["n2", "n3"] }, { id: "n4", items: ["n5"] }] }],
      sections: data().lists[0].sections,
    })
    await show()
    await more("More for this check", "Copy to other stores")
    const sheet = await screen.findByRole("dialog", { name: "Copy Glendale’s Night list" })
    expect(sheet.textContent).toContain("Its 1 task will be replaced")
    expect(sheet.textContent).toContain("Hollywood loses its own Night tasks, steps, how-to photos and hours, and gets Glendale’s 3 tasks instead.")
    fireEvent.click(within(sheet).getByRole("button", { name: "Copy to Hollywood" }))
    await waitFor(() => expect(said()).toContain("Copied to Hollywood"))
    expect(copyChecklistToOtherStores).toHaveBeenCalledWith({ storeId: "g", kind: "EVENING", toStoreIds: ["h"] })
    undo()
    await waitFor(() => expect(saveChecklist).toHaveBeenCalledTimes(1))
    const back = saveChecklist.mock.calls[0][0]
    expect(back.storeId).toBe("h")
    expect(back.sections[0].items[0].en).toBe("Lock the door")
    expect(back.knownIds).toContain("n2")
  })

  it("a link with a store, a check and a task opens straight to it", async () => {
    window.history.replaceState(null, "", "/dashboard/checks/checklists?store=h&kind=EVENING&item=it_lock")
    await show()
    expect((within(await screen.findByTestId("task-panel")).getByLabelText("Task name") as HTMLInputElement).value).toBe("Lock the door")
  })
})
