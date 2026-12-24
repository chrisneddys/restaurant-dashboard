// @vitest-environment jsdom
import { fireEvent, render } from "@testing-library/react"
import { describe, expect, it } from "vitest"
import { Answer } from "@/components/counter/ui"

const lead = (c: HTMLElement) => {
  const p = c.querySelector(".cu-answer")!.cloneNode(true) as HTMLElement
  p.querySelector(".cu-answer__rest")?.remove()
  return p.textContent
}
const LONG =
  "Food was 29.6% of sales, $2,755, 0.4 points under your 30.0% plan. The biggest price rise is tomato, $1.49 to $1.75. 3 sold lines are not fully costed, so the true cost is higher."

describe("Answer on a phone", () => {
  it("shows a short answer whole, with no More", () => {
    const { container } = render(<Answer>Hollywood costs <b>$10,020 a month</b>. The file is complete.</Answer>)
    expect(container.querySelector("button")).toBeNull()
    expect(container.textContent).toBe("Hollywood costs $10,020 a month. The file is complete.")
  })

  it("cuts a long one at the end of a sentence, never at a decimal point, and keeps every word", () => {
    const { container } = render(<Answer>{LONG}</Answer>)
    expect(lead(container)).toBe("Food was 29.6% of sales, $2,755, 0.4 points under your 30.0% plan.")
    expect(container.querySelector(".cu-answer")!.textContent).toBe(LONG)
  })

  it("opens and closes in place", () => {
    const { container, getByRole } = render(<Answer>{LONG}</Answer>)
    const rest = container.querySelector(".cu-answer__rest")!
    expect(rest.hasAttribute("data-open")).toBe(false)
    fireEvent.click(getByRole("button", { name: "Show the whole summary" }))
    expect(rest.hasAttribute("data-open")).toBe(true)
    expect(getByRole("button", { name: "Show less of this summary" }).getAttribute("aria-expanded")).toBe("true")
  })

  it("never cuts inside a bold figure and never after an initial", () => {
    const { container } = render(
      <Answer>
        <b>7 people. All</b> can sign in at Glendale today, and that is everyone. Jordan C. has no phone or email, so there is no way to send a PIN to them at all.
      </Answer>,
    )
    expect(lead(container)).toBe("7 people. All can sign in at Glendale today, and that is everyone.")
  })

  it("does not cost a More to hide a few words", () => {
    const text = `${"Ground beef costs you the most of everything that you bought from every vendor in the last thirty days. "}Nothing went down.`
    expect(render(<Answer>{text}</Answer>).container.querySelector("button")).toBeNull()
  })
})
