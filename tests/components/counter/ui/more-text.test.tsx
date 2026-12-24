// @vitest-environment jsdom
import { fireEvent, render } from "@testing-library/react"
import { describe, expect, it } from "vitest"
import { MoreText } from "@/components/counter/ui"

const LONG =
  "2 are in review and none of them has posted. Until they do, the food line is short by whatever they carry, and the reasons are on the invoices themselves."

describe("MoreText", () => {
  it("leaves a short note alone", () => {
    const { container } = render(<p><MoreText>Nothing is late.</MoreText></p>)
    expect(container.innerHTML).toBe("<p>Nothing is late.</p>")
  })

  it("keeps every word, and opens and closes in place", () => {
    const { container, getByRole } = render(<p><MoreText>{LONG}</MoreText></p>)
    expect(container.textContent).toBe(LONG)
    const rest = container.querySelector(".cu-answer__rest")!
    expect(rest.hasAttribute("data-open")).toBe(false)
    fireEvent.click(getByRole("button", { name: "Show the whole note" }))
    expect(rest.hasAttribute("data-open")).toBe(true)
    fireEvent.click(getByRole("button", { name: "Show less of this note" }))
    expect(rest.hasAttribute("data-open")).toBe(false)
  })
})
