// @vitest-environment jsdom
import { act, fireEvent, render } from "@testing-library/react"
import type { ReactNode } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("next/link", () => ({
  default: ({ prefetch, children, ...rest }: { prefetch: boolean | null; children?: ReactNode }) => (
    <a data-prefetch={String(prefetch)} {...rest}>{children}</a>
  ),
}))

import { IntentLink } from "@/components/counter/shell/intent-link"

const state = (a: Element) => a.getAttribute("data-prefetch")
const wait = (ms: number) => act(() => { vi.advanceTimersByTime(ms) })

describe("IntentLink", () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it("fetches when the pointer rests on it, not when it crosses", () => {
    const a = render(<IntentLink href="/m/pnl">P&L</IntentLink>).getByText("P&L")
    fireEvent.pointerEnter(a, { pointerType: "mouse" })
    wait(20)
    fireEvent.pointerLeave(a, { pointerType: "mouse" })
    wait(500)
    expect(state(a)).toBe("null")
    fireEvent.pointerEnter(a, { pointerType: "mouse" })
    wait(60)
    expect(state(a)).toBe("true")
  })

  it("fetches when a finger lands, unless it starts to scroll", () => {
    const a = render(<IntentLink href="/m/pnl">P&L</IntentLink>).getByText("P&L")
    fireEvent.touchStart(a)
    fireEvent.touchMove(a)
    wait(500)
    expect(state(a)).toBe("null")
    fireEvent.touchStart(a)
    wait(40)
    expect(state(a)).toBe("true")
  })

  it("fetches warm links on its own, one at a time, once the page is quiet", () => {
    const { getByText, queryByText, rerender } = render(<><IntentLink warm href="/a">A</IntentLink><IntentLink warm href="/b">B</IntentLink><IntentLink href="/c">C</IntentLink></>)
    expect(state(getByText("A"))).toBe("null")
    wait(710)
    expect([state(getByText("A")), state(getByText("B"))]).toEqual(["true", "null"])
    wait(200)
    expect([state(getByText("B")), state(getByText("C"))]).toEqual(["true", "null"])
    rerender(<IntentLink warm href="/d">D</IntentLink>)
    expect(queryByText("A")).toBeNull()
  })

  it("leaves no timer running once every warm link has gone", () => {
    const { unmount } = render(<IntentLink warm href="/a">A</IntentLink>)
    expect(vi.getTimerCount()).toBeGreaterThan(0)
    unmount()
    expect(vi.getTimerCount()).toBe(0)
  })

  it("never fetches a link that asked not to be", () => {
    const a = render(<IntentLink prefetch={false} href="/a">A</IntentLink>).getByText("A")
    fireEvent.focus(a)
    expect(state(a)).toBe("false")
  })
})
