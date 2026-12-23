/*
 * A page's groups are the menu a question starts with, not the whole of it:
 * a department the question names is added, on every page.
 */
import { describe, expect, it, vi } from "vitest"

vi.mock("@/lib/prisma", () => ({ prisma: {} }))

import { NAV_TOOL_GROUPS, activeToolsForPage, groupsNamedIn } from "@/lib/chat/tool-groups"

describe("activeToolsForPage", () => {
  it.each(Object.keys(NAV_TOOL_GROUPS))("%s can look up the latest invoice", (page) => {
    expect(activeToolsForPage(page, "what the latest invoice in glendale")).toContain("listInvoices")
  })

  it("only ever adds to the page's own set", () => {
    for (const page of Object.keys(NAV_TOOL_GROUPS)) {
      const base = activeToolsForPage(page)!
      expect(activeToolsForPage(page, "labor, invoices and reviews last week")).toEqual(expect.arrayContaining(base))
    }
  })

  it("a question that names no department is read by the classifier, not guessed from the page", () => {
    expect(activeToolsForPage("labor", "what changed?")).toBeNull()
    expect(activeToolsForPage("labor")).toContain("getLaborActuals")
    expect(activeToolsForPage(null, "latest invoice")).toBeNull()
  })
})

describe("groupsNamedIn", () => {
  it.each([
    ["How much does 1 burger cost to make with", ["costs", "recipes", "menu"]],
    ["What was on the Vitco one?", ["invoices"]],
    ["Glendale inventory.", ["inventory"]],
    ["Sales in Glendale last night.", ["sales"]],
    ["who's closing tonight?", ["labor"]],
    ["how many buns do we have left", ["inventory", "costs"]],
    ["what do I need to order?", ["inventory"]],
    ["did bread go up?", ["costs"]],
    ["how much did we spend on ground beef", ["invoices", "costs"]],
    ["what sells best in van nuys", ["menu"]],
    ["how will this weekend be", ["forecasts"]],
    ["who was on shift saturday", ["labor"]],
  ])("%s", (question, groups) => {
    expect(groupsNamedIn(question)).toEqual(expect.arrayContaining(groups))
  })
})
