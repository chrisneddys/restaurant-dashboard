// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"

vi.mock("@/lib/counter/actions/conversation", () => ({ rateAskTurn: vi.fn(async () => ({ ok: true })) }))
vi.mock("@/components/counter/ask/ask-voice", () => ({ AskVoice: () => null }))

import { AskPill } from "@/components/counter/shell/ask-pill"
import { AskSurface } from "@/components/counter/ask/ask-surface"
import { forgetBrief } from "@/components/counter/ask/ask-start"
import type { SwitchableStore } from "@/components/counter/shell/store-switcher"
import type { AskEngine } from "@/lib/counter/ask-engine-host"

const STORES: SwitchableStore[] = [
  { id: "hollywood", name: "Hollywood", stage: "trading" },
  { id: "glendale", name: "Glendale", stage: "warming_up" },
]
const FOUND = [
  {
    title: "Invoices",
    rows: [
      { key: "invoice:a", title: "Vitco #96436", sub: "Glendale, Dec 22", end: "$952.71", href: "/dashboard/invoices/a" },
      { key: "invoice:b", title: "Sysco #396436", sub: "Glendale, Dec 21", end: "$827.45", href: "/dashboard/invoices/b" },
    ],
  },
]

function engineWith(over: Partial<AskEngine> = {}): AskEngine {
  return {
    turns: [],
    state: { status: "idle" },
    conversationId: null,
    askedAt: null,
    lastTurnId: null,
    ask: vi.fn(),
    follow: vi.fn(),
    stop: vi.fn(),
    reset: vi.fn(),
    ...over,
  }
}
const asking = (question: string) =>
  engineWith({ turns: [{ id: "0", question, state: { status: "asking", question, steps: [] } }], state: { status: "asking", question, steps: [] }, askedAt: 1 })

const base = {
  pathname: "/dashboard/pnl",
  params: new URLSearchParams("range=d7&store=hollywood"),
  storeName: "Hollywood",
  today: new Date(2026, 7, 24),
}
const panel = () => document.querySelector<HTMLDialogElement>("[data-askp]")!
const box = () => screen.getByLabelText("Ask a question") as HTMLTextAreaElement
const type = (value: string) => fireEvent.change(box(), { target: { value } })
const press = (key: string, init = {}) => fireEvent.keyDown(document.activeElement ?? document.body, { key, ...init })
const summon = () => press("k", { metaKey: true })

let findStatus = 200
beforeEach(() => {
  localStorage.clear()
  forgetBrief()
  findStatus = 200
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      const body = url.startsWith("/api/find")
        ? { groups: FOUND }
        : url.startsWith("/api/chat/brief")
          ? { items: [{ id: "x", value: "$57,634", label: "Sales", sub: "last 7 days", tone: "neutral", question: "How were sales?" }] }
          : { conversations: [{ id: "c1", title: "Newest invoices", updatedAt: "2026-08-23T18:00:00Z" }] }
      return new Response(JSON.stringify(body), { status: url.startsWith("/api/find") ? findStatus : 200 })
    }),
  )
})
afterEach(() => vi.unstubAllGlobals())

describe("AskSurface", () => {
  it("opens from the bar and from ⌘K, without going modal or dimming the page", () => {
    const show = vi.spyOn(HTMLDialogElement.prototype, "showModal")
    render(<><AskPill /><AskSurface {...base} engine={engineWith()} /></>)
    expect(panel().open).toBe(false)
    fireEvent.click(screen.getByRole("button", { name: "Ask CNE AI" }))
    expect(panel().open).toBe(true)
    expect(document.activeElement).toBe(box())
    summon()
    expect(panel().open).toBe(false)
    summon()
    expect(panel().open).toBe(true)
    expect(show).not.toHaveBeenCalled()
  })

  it("keeps a press made before its code arrived", () => {
    const { rerender } = render(<AskPill />)
    fireEvent.click(screen.getByRole("button", { name: "Ask CNE AI" }))
    rerender(<><AskPill /><AskSurface {...base} engine={engineWith()} /></>)
    expect(panel().open).toBe(true)
  })

  it("says which page, store and dates it is asked about, and names an open record alone", () => {
    const { rerender } = render(<AskSurface {...base} engine={engineWith()} />)
    expect(panel().querySelector(".askp__head p")?.textContent).toBe("Asking about P&L · Hollywood · Last 7 days")
    rerender(<AskSurface {...base} pathname="/dashboard/invoices/a" leaf="Vitco #96436" engine={engineWith()} />)
    expect(panel().querySelector(".askp__head p")?.textContent).toBe("Asking about Vitco #96436")
  })

  it("opens on what is worth asking, this page's questions and the last ones asked", async () => {
    const engine = engineWith()
    render(<AskSurface {...base} engine={engine} suggestions={["Why is profit down?"]} />)
    summon()
    expect(await screen.findByText("Newest invoices")).toBeTruthy()
    expect(screen.getByText("Yesterday")).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "Why is profit down?" }))
    expect(engine.follow).toHaveBeenCalledWith("Why is profit down?", expect.objectContaining({ store: "Hollywood", at: "/dashboard/pnl?store=hollywood" }))
  })

  it("sends a page button's question at once", () => {
    const engine = engineWith()
    render(<><button data-askabout="Why is rent up?">Ask about this</button><AskSurface {...base} engine={engine} /></>)
    fireEvent.click(screen.getByText("Ask about this"))
    expect(panel().open).toBe(true)
    expect(engine.follow).toHaveBeenCalledWith("Why is rent up?", expect.anything())
  })

  it("closing hides: the answer in flight is neither stopped nor forgotten", () => {
    const engine = asking("How were sales?")
    render(<AskSurface {...base} engine={engine} />)
    summon()
    press("Escape")
    expect(panel().open).toBe(false)
    expect(engine.stop).not.toHaveBeenCalled()
    expect(engine.reset).not.toHaveBeenCalled()
    summon()
    expect(screen.getAllByText("How were sales?").length).toBeGreaterThan(0)
  })

  it("queues a question typed over an answer and sends it when that one settles", () => {
    const engine = asking("How were sales?")
    const { rerender } = render(<AskSurface {...base} engine={engine} />)
    summon()
    type("and labor?")
    fireEvent.keyDown(box(), { key: "Enter" })
    expect(engine.follow).not.toHaveBeenCalled()
    expect(screen.getByText("Next in line")).toBeTruthy()
    rerender(<AskSurface {...base} engine={{ ...engine, state: { status: "idle" } }} />)
    expect(engine.follow).toHaveBeenCalledTimes(1)
  })

  it("gives focus back to what opened it, and closes on a press outside", () => {
    render(<><AskPill /><button>Elsewhere</button><AskSurface {...base} engine={engineWith()} /></>)
    const pill = screen.getByRole("button", { name: "Ask CNE AI" })
    pill.focus()
    fireEvent.click(pill)
    press("Escape")
    expect(document.activeElement).toBe(pill)
    fireEvent.click(pill)
    fireEvent.pointerDown(box())
    expect(panel().open).toBe(true)
    fireEvent.pointerDown(screen.getByText("Elsewhere"))
    expect(panel().open).toBe(false)
  })

  it("leaves Escape to a pop-up standing over it", () => {
    render(<AskSurface {...base} engine={engineWith()} />)
    summon()
    box().blur()
    const real = document.querySelector.bind(document)
    const spy = vi.spyOn(document, "querySelector").mockImplementation((s: string) => (s === "dialog:modal" ? document.body : real(s)))
    press("Escape")
    spy.mockRestore()
    expect(panel().open).toBe(true)
  })

  it("closes when a link takes the page elsewhere", () => {
    const { rerender } = render(<AskSurface {...base} engine={engineWith()} />)
    summon()
    rerender(<AskSurface {...base} pathname="/dashboard/orders" engine={engineWith()} />)
    expect(panel().open).toBe(false)
  })

  describe("typing", () => {
    const row = (name: RegExp) => screen.findByRole("option", { name })
    const marked = () => screen.getAllByRole("option").find((o) => o.getAttribute("aria-selected") === "true")!

    it("asks on Enter even with matches showing", async () => {
      const engine = engineWith()
      render(<AskSurface {...base} engine={engine} />)
      summon()
      type("vitco")
      await row(/Vitco #96436/)
      expect(marked().textContent).toContain("Ask")
      fireEvent.keyDown(box(), { key: "Enter" })
      expect(engine.follow).toHaveBeenCalledWith("vitco", expect.anything())
    })

    it("marks the invoice when its number was typed, not one that merely contains it", async () => {
      render(<AskSurface {...base} engine={engineWith()} />)
      summon()
      type("#396436")
      await row(/Sysco/)
      expect(marked().getAttribute("href")).toBe("/dashboard/invoices/b")
    })

    it("moves the mark with the arrows, and does not touch the conversation", async () => {
      const engine = asking("How were sales?")
      render(<AskSurface {...base} engine={engine} />)
      summon()
      type("vitco")
      await row(/Vitco/)
      fireEvent.keyDown(box(), { key: "ArrowDown" })
      expect(marked().textContent).toContain("Vitco")
      expect(engine.reset).not.toHaveBeenCalled()
    })

    it("does not send while a character is being composed", () => {
      const engine = engineWith()
      render(<AskSurface {...base} engine={engine} />)
      summon()
      type("ventas")
      fireEvent.keyDown(box(), { key: "Enter", isComposing: true })
      fireEvent.keyDown(box(), { key: "Enter", keyCode: 229 })
      expect(engine.follow).not.toHaveBeenCalled()
    })

    it("still switches store and dates by name", async () => {
      const onSelectStore = vi.fn()
      render(<AskSurface {...base} engine={engineWith()} stores={STORES} onSelectStore={onSelectStore} />)
      summon()
      type("glendale")
      fireEvent.click(await row(/Glendale.*Switch store/))
      expect(onSelectStore).toHaveBeenCalledWith("glendale")
      expect(panel().open).toBe(false)
      expect(box().value).toBe("")
    })

    it("says so when the search fails, and can still ask", async () => {
      findStatus = 500
      render(<AskSurface {...base} engine={engineWith()} />)
      summon()
      type("vitco")
      await waitFor(() => expect(screen.getByText(/Couldn’t search just now/)).toBeTruthy())
      expect(marked().textContent).toContain("vitco")
    })
  })

  it("starts over after half an hour away", () => {
    vi.useFakeTimers()
    try {
      const engine = engineWith()
      render(<AskSurface {...base} engine={engine} />)
      act(() => summon())
      type("sales")
      fireEvent.keyDown(box(), { key: "Enter" })
      press("Escape")
      vi.setSystemTime(Date.now() + 31 * 60_000)
      act(() => summon())
      expect(engine.reset).toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })
})
