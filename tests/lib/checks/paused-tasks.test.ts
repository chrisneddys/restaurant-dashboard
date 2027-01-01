import { describe, expect, it, vi } from "vitest"

vi.mock("@/lib/prisma", () => ({ prisma: {} }))
import { isPrepOfPaused } from "@/lib/checks/paused-tasks"

describe("isPrepOfPaused (#582)", () => {
  const hidden = (task: string, ...paused: string[]) => isPrepOfPaused(task, paused.length ? paused : ["Tomatoes"])
  it("leaves off the prep of a paused item, as the stores' lists say it", () => {
    for (const t of ["Prep tomato to bring it to 1.5 trays", "Prep tomatoes", "Slice the fresh tomatoes for lunch"]) expect(hidden(t)).toBe(true)
    expect(hidden("Prep lettuce and bring it to 1 tray", "Lettuce")).toBe(true)
  })
  it("keeps any task that is about more than that item", () => {
    for (const t of [
      "Wrap all the lettuce, tomatoes, onions, and pickles, and put them in the fridge so we can use them tomorrow.",
      "Prep tomato and onion", "Prep tomatoes & lettuce", "Prep tomato paste", "Prep lettuce and bring it to 1.5 trays", "Restock prep stations and fries before shift change", "Clean the tomato slicer",
      "Prep tomatoes to 1 tray, then prep onions to 2 trays", "Slice tomatoes for burgers and onions for the grill", "Prep tomatoes up to the line and clean the slicer",
    ]) expect(hidden(t)).toBe(false)
    expect(isPrepOfPaused("Prep tomato", [])).toBe(false)
  })
})
