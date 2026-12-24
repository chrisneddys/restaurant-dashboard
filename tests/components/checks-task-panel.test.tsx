// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest"
import { act, fireEvent, render, screen, within } from "@testing-library/react"
import { useState } from "react"
import { TaskPanel } from "@/app/dashboard/(counter)/checks/checklists/task-panel"
import { CrewView } from "@/app/dashboard/(counter)/checks/checklists/crew-view"
import type { EditorItem, EditorTemplate } from "@/lib/counter/adapters/checks-checklists"
import { crewHelp, tickLinesFor, tickSteps } from "@/lib/checks/help"

vi.mock("@/styles/counter-checks-kit.css", () => ({}))

/**
 * The task panel on the Checklists editor (2026-12-18): one task's name,
 * switches, steps as rows, paste, photos and preview. Every edit reaches the
 * page as a patch in the stored shape (`helpEn` / `helpEs` text, one line per
 * row, "#" for a group), which the crew page reads unchanged.
 */

const base: EditorItem = {
  id: "i1",
  en: "Set up kitchen",
  es: "Preparar la cocina",
  photoRequired: false,
  helpEn: "",
  helpEs: "",
  helpPhotos: [],
  helpTicks: false,
}

function setup(over: Partial<EditorItem> = {}) {
  const patches: Array<Partial<EditorItem>> = []
  const onRemove = vi.fn()
  const say = vi.fn()
  let current: EditorItem = { ...base, ...over }
  function Harness() {
    const [item, setItem] = useState(current)
    return (
      <TaskPanel
        item={item}
        onChange={(p) => {
          patches.push(p)
          setItem((i) => (current = { ...i, ...p }))
        }}
        onRemove={onRemove}
        onClose={() => {}}
        onTry={() => {}}
        say={say}
      />
    )
  }
  render(<Harness />)
  return { patches, onRemove, say, item: () => current }
}

const field = (name: string) => screen.getByRole("textbox", { name }) as HTMLTextAreaElement
const caretToEnd = (el: HTMLTextAreaElement) => el.setSelectionRange(el.value.length, el.value.length)

describe("TaskPanel steps", () => {
  it("Enter adds a step below and focuses it; typing there writes the stored text", () => {
    const { item } = setup({ helpEn: "Turn on the lights\nTurn on the hood", helpTicks: true })
    const first = field("Step 1")
    caretToEnd(first)
    fireEvent.keyDown(first, { key: "Enter" })
    const added = field("Step 2")
    expect(added.value).toBe("")
    expect(document.activeElement).toBe(added)
    expect(field("Step 3").value).toBe("Turn on the hood")
    fireEvent.change(added, { target: { value: "Grill to 375°" } })
    expect(item().helpEn).toBe("Turn on the lights\nGrill to 375°\nTurn on the hood")
    // The temperature gets the tag crew see.
    expect(screen.getByText("375°", { selector: ".cle-temp" })).toBeTruthy()
  })

  it("Enter in the middle of a step splits it at the caret", () => {
    const { item } = setup({ helpEn: "Lights then hood", helpTicks: true })
    const first = field("Step 1")
    first.setSelectionRange(6, 6)
    fireEvent.keyDown(first, { key: "Enter" })
    expect(item().helpEn).toBe("Lights\nthen hood")
  })

  it("Backspace on an empty step removes it and focuses the one before", () => {
    setup({ helpEn: "a\nb", helpTicks: true })
    caretToEnd(field("Step 2"))
    fireEvent.keyDown(field("Step 2"), { key: "Enter" })
    const empty = field("Step 3")
    fireEvent.keyDown(empty, { key: "Backspace" })
    expect(screen.queryByRole("textbox", { name: "Step 3" })).toBeNull()
    expect(document.activeElement).toBe(field("Step 2"))
  })

  it("Backspace on a step with words leaves it alone", () => {
    setup({ helpEn: "a", helpTicks: true })
    fireEvent.keyDown(field("Step 1"), { key: "Backspace" })
    expect(field("Step 1").value).toBe("a")
  })

  it("adds a group as a heading line", () => {
    const { item } = setup({ helpEn: "a", helpTicks: true })
    fireEvent.click(screen.getByRole("button", { name: "Add a group" }))
    const g = field("Group 1")
    expect(document.activeElement).toBe(g)
    fireEvent.change(g, { target: { value: "Main grill" } })
    fireEvent.change(field("Step 2"), { target: { value: "Two trays of meat" } })
    expect(item().helpEn).toBe("a\n# Main grill\nTwo trays of meat")
  })

  it("removes a step with its button", () => {
    const { item, say } = setup({ helpEn: "a\nb", helpTicks: true })
    fireEvent.click(screen.getByRole("button", { name: "Remove step 1" }))
    expect(item().helpEn).toBe("b")
    // Said with an Undo that puts it back where it was.
    expect(say).toHaveBeenCalledWith("Step removed", expect.any(Function))
    act(() => say.mock.calls[0][1]())
    expect(item().helpEn).toBe("a\nb")
  })

  it("moves a step with the arrow keys on its grip", () => {
    const { item } = setup({ helpEn: "# G\na\nb", helpTicks: true })
    fireEvent.keyDown(screen.getByRole("button", { name: /^Move step 2/ }), { key: "ArrowUp" })
    expect(item().helpEn).toBe("# G\nb\na")
  })

  it("the stored text reads back on the crew page as the same steps", () => {
    const { item } = setup({ helpEn: "# Grill\nHeat to 375°\nScrape", helpEs: "# Plancha\nCalienta a 375°\nRaspa", helpTicks: true })
    fireEvent.click(screen.getByRole("button", { name: /^Spanish/ }))
    fireEvent.change(field("Step 2 in Spanish"), { target: { value: "Ráspala" } })
    const help = crewHelp(item())!
    expect(help.ticks).toBe(true)
    expect(tickSteps(help.en)).toEqual(["Heat to 375°", "Scrape"])
    expect(tickLinesFor(help, "es")).toEqual([
      { head: "Plancha", k: null },
      { text: "Calienta a 375°", k: 0 },
      { text: "Ráspala", k: 1 },
    ])
  })
})

describe("Break into steps", () => {
  it("turning it off keeps the steps as how-to steps", () => {
    const { patches, item } = setup({ helpEn: "a\nb", helpTicks: true })
    fireEvent.click(screen.getByRole("switch", { name: /^Break into steps/ }))
    expect(patches.at(-1)).toEqual({ helpTicks: false })
    expect(item().helpEn).toBe("a\nb")
    expect(screen.getByText("2 how-to steps")).toBeTruthy()
    expect(field("Step 1").value).toBe("a")
  })

  it("an existing how-to list with ticks off shows the same rows, the switch off", () => {
    setup({ helpEn: "# Close\nLock the door", helpTicks: false })
    expect(screen.getByRole("switch", { name: /^Break into steps/ }).getAttribute("aria-checked")).toBe("false")
    expect(field("Group 1").value).toBe("Close")
    expect(screen.getByText(/no ticking/)).toBeTruthy()
  })

  it("turning it on with no steps starts the first one, focused", () => {
    const { patches } = setup()
    expect(screen.queryByRole("textbox", { name: "Step 1" })).toBeNull()
    fireEvent.click(screen.getByRole("switch", { name: /^Break into steps/ }))
    expect(patches).toContainEqual({ helpTicks: true })
    expect(document.activeElement).toBe(field("Step 1"))
  })
})

describe("Paste a list", () => {
  const openPaste = async () => {
    fireEvent.click(screen.getByRole("button", { name: "Paste a list" }))
    return await screen.findByRole("dialog", { name: "Paste a list" })
  }

  it("previews the split and adds to the end", async () => {
    const { item } = setup({ helpEn: "First", helpTicks: true })
    const dialog = await openPaste()
    fireEvent.change(within(dialog).getByRole("textbox"), { target: { value: "1. Lights\n\n- Hood\nMain grill:\n• Meat" } })
    const preview = within(dialog).getByRole("list", { name: "How it will split" })
    expect(within(preview).getAllByRole("listitem").map((l) => l.textContent)).toEqual(["Lights", "Hood", "Main grill", "Meat"])
    fireEvent.click(within(dialog).getByRole("button", { name: "Add 3 steps and 1 group" }))
    expect(item().helpEn).toBe("First\nLights\nHood\n# Main grill\nMeat")
    expect(screen.queryByRole("dialog")).toBeNull()
  })

  it("replaces every step", async () => {
    const { item } = setup({ helpEn: "Old one\nOld two", helpEs: "Viejo uno\nViejo dos", helpTicks: true })
    const dialog = await openPaste()
    fireEvent.change(within(dialog).getByRole("textbox"), { target: { value: "New one\nNew two" } })
    fireEvent.click(within(dialog).getByRole("button", { name: "Replace all steps" }))
    expect(item().helpEn).toBe("New one\nNew two")
    expect(item().helpEs).toBe("")
  })

  it("refuses a paste past the save's limit, and says why", async () => {
    setup({ helpEn: "a", helpTicks: true })
    const dialog = await openPaste()
    fireEvent.change(within(dialog).getByRole("textbox"), { target: { value: Array.from({ length: 120 }, (_, i) => `Step number ${i} with some words`).join("\n") } })
    expect(within(dialog).getByRole("alert").textContent).toMatch(/too long to save/)
    expect((within(dialog).getByRole("button", { name: /^Add 120 steps/ }) as HTMLButtonElement).disabled).toBe(true)
  })
})

describe("Spanish that doesn't line up", () => {
  it("is flagged, kept as typed while the English is edited, and fixed in place", () => {
    const { item } = setup({ helpEn: "# Grill\nHeat\nScrape", helpEs: "Calienta\n# Plancha\nRaspa", helpTicks: true })
    expect(screen.getByText(/Spanish steps don't match/)).toBeTruthy()
    fireEvent.change(field("Step 1"), { target: { value: "Heat it" } })
    expect(item()).toMatchObject({ helpEn: "# Grill\nHeat it\nScrape", helpEs: "Calienta\n# Plancha\nRaspa" })
    fireEvent.click(screen.getByRole("button", { name: "Fix the Spanish" }))
    fireEvent.click(screen.getByRole("button", { name: "Match them up by order" }))
    expect(item().helpEs).toBe("# Plancha\nCalienta\nRaspa")
    expect(screen.queryByText(/Spanish steps don't match/)).toBeNull()
  })
})

describe("the task itself", () => {
  it("writes the names and Photo required as patches", () => {
    const { patches } = setup()
    fireEvent.change(field("Name"), { target: { value: "Set up the kitchen" } })
    fireEvent.click(screen.getByRole("switch", { name: /^Photo required/ }))
    expect(patches).toEqual([{ en: "Set up the kitchen" }, { photoRequired: true }])
  })

  it("Remove task goes straight through: the page says so with Undo", () => {
    const { onRemove } = setup({ helpEn: "a\nb", helpTicks: true })
    fireEvent.click(screen.getByRole("button", { name: "Remove task" }))
    expect(onRemove).toHaveBeenCalledTimes(1)
  })
})

describe("Crew's view", () => {
  const list = (items: EditorItem[]): EditorTemplate => ({
    key: "st-night",
    storeId: "st",
    storeName: "Glendale",
    kind: "EVENING",
    label: "Night",
    opensAtMin: 1050,
    submitFromMin: 1470,
    dueAtMin: 1560,
    dueByWeekday: [],
    graceMin: 0,
    enabled: true,
    thanksgivingOff: false,
    thanksgivingOpensMin: null,
    thanksgivingDueMin: null,
    christmasOff: false,
    christmasOpensMin: null,
    christmasDueMin: null,
    sections: [
      { id: "s1", nameEn: "Kitchen", nameEs: "Cocina", enabled: true, items },
      { id: "s2", nameEn: "Patio", nameEs: "", enabled: false, items: [{ ...base, id: "hid", en: "Hidden one" }] },
    ],
  })

  it("shows the list as crew see it, ticks only here, and leaves hidden sections out", () => {
    const onItemChange = vi.fn()
    render(<CrewView template={list([{ ...base, helpEn: "# Grill\nHeat to 375°", helpTicks: true }])} first={null} phone={false} onItemChange={onItemChange} onOpen={() => {}} />)
    expect(screen.queryByText("Hidden one")).toBeNull()
    expect(screen.getByText("0/1")).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: /^Set up kitchen/ }))
    fireEvent.click(screen.getByRole("button", { name: /Heat to/ }))
    expect(screen.getByText("1/1")).toBeTruthy()
    expect(onItemChange).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole("button", { name: "Spanish" }))
    expect(screen.getByText("Cocina")).toBeTruthy()
    expect(screen.getByText(/cierra 2:00 am/)).toBeTruthy()
  })

  it("lists tasks with no Spanish, and Add it opens that task's wording", () => {
    const onItemChange = vi.fn()
    render(<CrewView template={list([base, { ...base, id: "i2", en: "Lock up", es: "" }])} first={null} phone={false} onItemChange={onItemChange} onOpen={() => {}} />)
    expect(screen.getByText("1 task with no Spanish")).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: /Add it/ }))
    fireEvent.change(field("Spanish name"), { target: { value: "Cierra" } })
    expect(onItemChange).toHaveBeenCalledWith("i2", { es: "Cierra" })
  })
})
