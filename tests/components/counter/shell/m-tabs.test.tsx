// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react"

const nav = vi.hoisted(() => ({ path: "/m", search: "", push: vi.fn() }))
vi.mock("next/navigation", () => ({
  usePathname: () => nav.path,
  useSearchParams: () => new URLSearchParams(nav.search),
  useRouter: () => ({ push: nav.push, replace: vi.fn(), prefetch: vi.fn(), back: vi.fn() }),
}))

import { ASK_FROM_KEY, MTabs } from "@/components/counter/shell/m-tabs"

function at(path: string, search = "") {
  nav.path = path
  nav.search = search
  return render(<MTabs />)
}
const bar = () => screen.getByRole("navigation", { name: "Primary" })

beforeEach(() => {
  nav.push.mockReset()
  sessionStorage.clear()
})
afterEach(cleanup)

describe("MTabs — the floating pill at rest", () => {
  it("draws four tabs and the CNE AI key, and no Ask tab", () => {
    at("/m")
    const links = within(bar()).getAllByRole("link")
    expect(links.map((a) => a.getAttribute("aria-label") ?? a.textContent)).toEqual([
      "Today",
      "Inventory",
      "Invoices",
      "More",
      "Ask CNE AI",
    ])
    expect(within(bar()).getByRole("img", { name: "CNE AI" })).toBeTruthy()
    expect(bar().hasAttribute("data-ask")).toBe(false)
  })

  it("lights the current tab with aria-current alone", () => {
    at("/m/invoices/I28517")
    const current = within(bar()).getAllByRole("link").filter((a) => a.getAttribute("aria-current") === "page")
    expect(current.map((a) => a.textContent)).toEqual(["Invoices"])
  })

  it("lights the phone twin's tab on a desk page", () => {
    at("/dashboard/count/setup")
    expect(within(bar()).getByRole("link", { name: "Inventory" }).getAttribute("aria-current")).toBe("page")
  })

  it("carries the window and store on every tab, and the page too on the key", () => {
    at("/m/invoices", "range=d30&store=s_gl&q=beef")
    for (const a of within(bar()).getAllByRole("link")) {
      if (a.getAttribute("aria-label") === "Ask CNE AI") continue
      expect(a.getAttribute("href")).toMatch(/\?range=d30&store=s_gl$/)
    }
    expect(within(bar()).getByRole("link", { name: "Ask CNE AI" }).getAttribute("href")).toBe(
      `/m/ask?store=s_gl&range=d30&asked=${encodeURIComponent("/m/invoices?store=s_gl")}`,
    )
  })

  it("asks about yesterday from a page showing its default day", () => {
    at("/m/pnl")
    expect(within(bar()).getByRole("link", { name: "Ask CNE AI" }).getAttribute("href")).toContain("range=yesterday")
  })

  it("keeps an empty, inert answer slot, and the tabs live", () => {
    at("/m")
    const slot = document.getElementById("m-ask-slot")!
    expect(slot.childElementCount).toBe(0)
    expect(slot.hasAttribute("inert")).toBe(true)
    expect(bar().querySelector(".mtabs__tabs")!.hasAttribute("inert")).toBe(false)
  })

  it("remembers the page it is on, for the key to come back to", () => {
    at("/m/invoices", "range=d30&q=beef")
    expect(sessionStorage.getItem(ASK_FROM_KEY)).toBe("/m/invoices?range=d30&q=beef")
  })
})

describe("MTabs — ask mode, from the URL", () => {
  it("folds the tabs and opens the slot on the phone Ask page and below", () => {
    for (const path of ["/m/ask", "/m/ask/t_1"]) {
      at(path)
      expect(bar().hasAttribute("data-ask")).toBe(true)
      expect(bar().querySelector(".mtabs__tabs")!.hasAttribute("inert")).toBe(true)
      const slot = document.getElementById("m-ask-slot")!
      expect(slot.hasAttribute("inert")).toBe(false)
      expect(slot.childElementCount).toBe(0)
      cleanup()
    }
  })

  it("does not overwrite where Ask was opened from", () => {
    sessionStorage.setItem(ASK_FROM_KEY, "/m/count")
    at("/m/ask")
    expect(sessionStorage.getItem(ASK_FROM_KEY)).toBe("/m/count")
  })

  it("turns the key into Close, back to the page Ask was opened from", () => {
    sessionStorage.setItem(ASK_FROM_KEY, "/m/invoices?range=d30")
    at("/m/ask", "range=d30")
    const key = within(bar()).getByRole("link", { name: "Close CNE AI" })
    fireEvent.click(key)
    expect(nav.push).toHaveBeenCalledWith("/m/invoices?range=d30")
  })

  it("falls back to Today, keeping the window, when nothing is behind Ask", () => {
    at("/m/ask", "range=d30&q=x")
    const key = within(bar()).getByRole("link", { name: "Close CNE AI" })
    expect(key.getAttribute("href")).toBe("/m?range=d30")
    fireEvent.click(key)
    expect(nav.push).not.toHaveBeenCalled()
  })

  it("never returns into Ask itself or off the site", () => {
    for (const from of ["/m/ask/t_9", "//evil.example/x", "https://evil.example"]) {
      sessionStorage.setItem(ASK_FROM_KEY, from)
      at("/m/ask")
      fireEvent.click(within(bar()).getByRole("link", { name: "Close CNE AI" }))
      expect(nav.push).not.toHaveBeenCalled()
      cleanup()
    }
  })

  it("is never ask mode on a desk page", () => {
    at("/dashboard/ask")
    expect(bar().hasAttribute("data-ask")).toBe(false)
  })
})
