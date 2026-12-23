// @vitest-environment jsdom
import { describe, it, expect } from "vitest"
import { render, screen } from "@testing-library/react"
import { AskPill } from "@/components/counter/shell/ask-pill"
import { Topbar } from "@/components/counter/shell/topbar"

describe("Topbar", () => {
  // Owner, 2026-12-21 (the open look): the sidebar says where you are and the
  // ask pill sits at the foot of the page, so the top line keeps two things:
  // the way back from a detail page, and how fresh the figures are.
  it("is empty of controls on a top-level page", () => {
    const { container } = render(<Topbar pathname="/dashboard" storeName="Hollywood" />)
    const bar = container.querySelector(".topbar") as HTMLElement
    expect(bar.querySelector(".crumbs")).toBeNull()
    expect(bar.querySelector(".askbtn")).toBeNull()
    expect(screen.queryByRole("heading")).toBeNull()
    expect(bar.querySelector(".dr")).toBeNull()
    expect(bar.querySelector(".rail__store")).toBeNull()
  })

  it("shows a crumb back to the parent on a detail route, and names the record itself", () => {
    // The route IS the hierarchy (note 48): /dashboard/invoices/I28517 makes
    // Invoices the parent, and nothing is hand-wired.
    render(<Topbar pathname="/dashboard/invoices/I28517" storeName="Hollywood" leaf="I28517" />)
    const crumb = screen.getByRole("link", { name: /Invoices/ })
    expect(crumb.getAttribute("href")).toBe("/dashboard/invoices")
    expect(screen.getByRole("navigation", { name: /breadcrumb/i }).textContent).toContain(
      "Hollywood, I28517",
    )
  })

  it("offers no parent crumb on a top-level page", () => {
    render(<Topbar pathname="/dashboard/invoices" storeName="Hollywood" />)
    expect(screen.queryByRole("link", { name: "Invoices" })).toBeNull()
  })

  it("the ask pill opens the ⌘K surface through the attribute every .askmini uses", () => {
    const { container } = render(<AskPill />)
    const ask = container.querySelector(".askpill__main") as HTMLElement
    expect(ask.getAttribute("data-askabout")).toBe("")
    expect(ask.querySelector("kbd")?.textContent).toBe("⌘K")
  })

  it("says when the figures were last synced", () => {
    const now = new Date(2026, 7, 24, 9, 12)
    render(
      <Topbar
        pathname="/dashboard"
        sync={{ state: "synced", at: new Date(2026, 7, 24, 9, 0), now }}
      />,
    )
    expect(screen.getByText(/synced 12 min ago/i)).toBeTruthy()
  })

  it("renders no sync chip at all when there is no reading — a dot that means nothing is worse than none", () => {
    const { container } = render(<Topbar pathname="/dashboard" />)
    expect(container.querySelector(".sync")).toBeNull()
  })
})
