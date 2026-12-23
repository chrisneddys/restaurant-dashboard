// @vitest-environment jsdom
/**
 * ChrisnEddys AI, "A · Thread" — the answer layout, folding older answers,
 * the start screen's "Right now" rows, and the phone composer's portal.
 *
 * Every figure here is a test fixture; the product draws only what the
 * answer filed (`selectFiledReturn`) and what `GET /api/chat/brief` returned.
 */
import { afterEach, describe, expect, it, vi } from "vitest"
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { ThreadAnswer } from "@/components/counter/ask/thread-answer"
import { AskThread, turnsFromStored, type ThreadTurn } from "@/components/counter/ask/thread"
import { AskStart, PickUp, forgetBrief } from "@/components/counter/ask/ask-start"
import { PhoneComposer, ASK_SLOT_ID } from "@/components/counter/ask/phone-composer"
import { groupPast } from "@/components/counter/ask/past-answers-body"
import type { AskAnswer, AskState } from "@/lib/counter/ask-state"
import type { AskTurn } from "@/lib/counter/adapters/ask"

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  document.getElementById(ASK_SLOT_ID)?.remove()
  // The composer keeps its draft across reloads; tests must not share one.
  localStorage.clear()
  sessionStorage.clear()
})

function answered(over: Partial<AskAnswer> = {}): AskState {
  return {
    status: "answered",
    answer: {
      question: "Why did we keep less this week?",
      filed: {
        verdict: "You kept less this week. Three things did it.",
        department: "P&L",
        scope: "",
        figures: [
          { value: "−$100", label: "Kept less this week", direction: "down" },
          { value: "−$60", label: "Labor ran over", delta: "Thu to Sat", direction: "down" },
          { value: "+$5", label: "Delivery fees", direction: "up" },
        ],
        followUps: ["Who worked the extra hours?", "What should I do?"],
        show: [],
      },
      body: "The rest is in the paragraph.",
      read: [
        { tool: "getPnlSummary", params: null, asOf: null },
        { tool: "getLaborActuals", params: null, asOf: null },
      ],
      shown: [],
      scope: null,
      form: "full",
      meta: null,
      messageId: null,
      unchecked: [],
      ...over,
    },
  }
}

describe("ThreadAnswer — the design mapped onto the answer parts", () => {
  it("leads with the first figure, then the verdict, then one row per other figure", () => {
    const { container } = render(<ThreadAnswer state={answered()} onAsk={() => {}} />)
    expect(container.querySelector(".ath-hero__v")?.textContent).toBe("−$100")
    expect(container.querySelector(".ath-say")?.textContent).toBe("You kept less this week. Three things did it.")
    const rows = [...container.querySelectorAll(".ath-row")]
    expect(rows.map((r) => r.querySelector(".ath-row__v")?.textContent)).toEqual(["−$60", "+$5"])
    expect(rows[0].querySelector(".ath-row__v")?.className).toContain("is-bad")
    expect(rows[1].querySelector(".ath-row__v")?.className).toContain("is-good")
    // The paragraph is kept, quiet, under the rows.
    expect(container.querySelector(".ath-note")?.textContent).toBe("The rest is in the paragraph.")
    // The order the mock draws.
    const order = [...container.querySelector(".ath-ans")!.children].map((c) => c.className.split(" ")[0])
    expect(order.indexOf("ath-hero")).toBeLessThan(order.indexOf("ath-say"))
    expect(order.indexOf("ath-say")).toBeLessThan(order.indexOf("ath-rows"))
    expect(order.indexOf("ath-rows")).toBeLessThan(order.indexOf("ath-checked"))
    expect(order.indexOf("ath-checked")).toBeLessThan(order.indexOf("ath-chips"))
  })

  it("says Numbers checked with one chip per source read", () => {
    const { container } = render(<ThreadAnswer state={answered()} onAsk={() => {}} />)
    const checked = container.querySelector(".ath-checked")!
    expect(checked.textContent).toContain("Numbers checked")
    expect(within(checked as HTMLElement).getAllByRole("listitem")).toHaveLength(2)
  })

  it("says Not checked instead when the answer check found an amount no lookup returned", () => {
    const { container } = render(<ThreadAnswer state={answered({ unchecked: ["$999"] })} onAsk={() => {}} />)
    const line = container.querySelector(".ath-checked")!
    expect(line.className).toContain("is-not")
    expect(line.textContent).toMatch(/Not checked/)
    expect(line.textContent).not.toMatch(/Numbers checked/)
  })

  it("follow-up chips and rows ask in the thread", () => {
    const onAsk = vi.fn()
    const { container } = render(<ThreadAnswer state={answered()} onAsk={onAsk} />)
    fireEvent.click(screen.getByRole("button", { name: "Who worked the extra hours?" }))
    expect(onAsk).toHaveBeenLastCalledWith("Who worked the extra hours?")
    fireEvent.click(container.querySelector(".ath-row")!)
    expect(onAsk).toHaveBeenLastCalledWith("What's behind labor ran over?")
  })

  it("draws no hero when nothing was filed, and leads with the sentence", () => {
    const { container } = render(
      <ThreadAnswer state={answered({ filed: null, form: "empty", body: "No data for that." })} onAsk={() => {}} />,
    )
    expect(container.querySelector(".ath-hero")).toBeNull()
    expect(container.querySelector(".ath-say")?.textContent).toBe("No data for that.")
    expect(container.querySelector(".ath-checked")).toBeNull()
  })

  it("thinking shows the real steps, the clock, and a place held for the answer", () => {
    const { container } = render(
      <ThreadAnswer
        state={{ status: "asking", question: "q", steps: [{ tool: "getPnlSummary", state: "read" }, { tool: "getLaborActuals", state: "reading" }] }}
        liveSince={Date.now() - 1200}
        onAsk={() => {}}
      />,
    )
    expect(container.querySelector(".ath-think__h")?.textContent).toMatch(/ · 1\.[2-9] s/)
    expect([...container.querySelectorAll(".ath-step")].map((s) => s.className)).toEqual([
      "ath-step is-read",
      "ath-step is-reading",
    ])
    expect(container.querySelectorAll(".ath-skel i")).toHaveLength(3)
  })

  it("streams: the hero and verdict the moment the return lands, prose as it grows, and the same nodes when it settles", () => {
    const settled = answered()
    const a = (settled as Extract<AskState, { status: "answered" }>).answer
    const asking = (text: string): AskState => ({
      status: "asking",
      question: a.question,
      steps: [{ tool: "getPnlSummary", state: "read" }],
      text,
      filed: a.filed,
      read: a.read,
      shown: [],
    })
    const { container, rerender } = render(<ThreadAnswer state={asking("The rest")} liveSince={Date.now() - 1200} onAsk={() => {}} />)
    expect(container.querySelector(".ath-think")).toBeNull()
    const hero = container.querySelector(".ath-hero__v")!
    const say = container.querySelector(".ath-say")!
    expect(hero.textContent).toBe("−$100")
    expect(say.textContent).toBe(a.filed!.verdict)
    expect(container.querySelector(".ath-note")?.textContent).toBe("The rest")
    // Nothing that needs the finished turn yet.
    expect(container.querySelector(".ath-chips")).toBeNull()
    expect(container.querySelector(".ath-checked")).toBeNull()

    rerender(<ThreadAnswer state={asking("The rest is in the paragraph.")} liveSince={Date.now() - 1200} onAsk={() => {}} />)
    expect(container.querySelector(".ath-note")?.textContent).toBe("The rest is in the paragraph.")

    rerender(<ThreadAnswer state={settled} liveSince={null} onAsk={() => {}} onRate={async () => null} />)
    // The same DOM nodes: settling adds below, it does not redraw above.
    expect(container.querySelector(".ath-hero__v")).toBe(hero)
    expect(container.querySelector(".ath-say")).toBe(say)
    expect(container.querySelector(".ath-chips")).not.toBeNull()
    expect(container.querySelector(".ath-checked")).not.toBeNull()
  })

  it("settling adds below the paragraph: the cache tag and 'Answered for' never land above the number", () => {
    const settled = answered({
      meta: { cached: true, cachedAt: null, failed: [], failedReasons: {} } as never,
      scope: { store: "Glendale", range: "Last 7 days" } as never,
    })
    const { container } = render(
      <ThreadAnswer state={settled} onAsk={() => {}} onFresh={() => {}} scopeNow={{ store: "Hollywood", range: "Today" }} />,
    )
    const order = [...container.querySelector(".ath-ans")!.children].map((c) => c.className.split(" ")[0])
    expect(order[0]).toBe("ath-hero")
    expect(order.indexOf("ath-was")).toBeGreaterThan(order.indexOf("ath-note"))
    expect(order.indexOf("cachetag")).toBeGreaterThan(order.indexOf("ath-note"))
  })

  it("folds rating, copy, sources and steps into ONE closed 'Sources and steps' row", () => {
    const { container } = render(<ThreadAnswer state={answered()} onAsk={() => {}} onRate={async () => null} />)
    const more = container.querySelectorAll("details.ath-more")
    expect(more).toHaveLength(1)
    expect((more[0] as HTMLDetailsElement).open).toBe(false)
    expect(more[0].querySelector("summary")?.textContent).toBe("Sources and steps")
    // Everything is still there, inside it.
    expect(more[0].querySelector('[aria-label="Good answer"]')).toBeTruthy()
    expect(within(more[0] as HTMLElement).getByRole("button", { name: "Copy" })).toBeTruthy()
    expect(more[0].textContent).toContain("P&L")
    expect(more[0].textContent).toContain("Read 2 sources")
    // No other footer rows under the answer.
    expect(container.querySelector(".ath-foot")).toBeNull()
    expect(container.querySelector(".drill")).toBeNull()
  })

  it("the thinking clock is never read out; only an announced turn is a live region", () => {
    const asking: AskState = { status: "asking", question: "q", steps: [] }
    const { container, rerender } = render(<ThreadAnswer state={asking} liveSince={Date.now() - 1200} onAsk={() => {}} />)
    const think = container.querySelector(".ath-think")!
    expect(think.getAttribute("aria-live")).toBe("polite")
    const clock = [...think.querySelectorAll("[aria-hidden='true']")].find((n) => n.textContent?.includes("1.2 s"))
    expect(clock).toBeTruthy()
    rerender(<ThreadAnswer state={asking} liveSince={Date.now() - 1200} onAsk={() => {}} announce={false} />)
    expect(container.querySelector(".ath-think")!.getAttribute("aria-live")).toBeNull()
  })

  it("a failed turn says why and offers to ask again", () => {
    const onFresh = vi.fn()
    render(<ThreadAnswer state={{ status: "failed", question: "q?", message: "The answer never arrived." }} onAsk={() => {}} onFresh={onFresh} />)
    expect(screen.getByText("The answer never arrived.")).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "Ask again" }))
    expect(onFresh).toHaveBeenCalledWith("q?")
  })
})

describe("AskThread — older answers fold to one line", () => {
  const turns: ThreadTurn[] = [
    { id: "a", question: "First?", state: answered() },
    { id: "b", question: "Second?", state: answered({ question: "Second?" }) },
  ]

  it("folds every answer but the newest to its number and title, and reopens on a tap", () => {
    const { container } = render(<AskThread turns={turns} liveSince={null} onAsk={() => {}} onContinue={() => {}} />)
    const folds = container.querySelectorAll(".ath-fold")
    expect(folds).toHaveLength(1)
    expect(folds[0].textContent).toContain("−$100")
    expect(folds[0].textContent).toContain("Kept less this week")
    expect(folds[0].getAttribute("aria-expanded")).toBe("false")
    // The folded turn's question and answer are not drawn; the newest is.
    expect(screen.queryByText("First?")).toBeNull()
    expect(screen.getByText("Second?")).toBeTruthy()
    expect(container.querySelectorAll(".ath-ans")).toHaveLength(1)

    fireEvent.click(folds[0])
    expect(folds[0].getAttribute("aria-expanded")).toBe("true")
    expect(screen.getByText("First?")).toBeTruthy()
    expect(container.querySelectorAll(".ath-ans")).toHaveLength(2)

    fireEvent.click(folds[0])
    expect(screen.queryByText("First?")).toBeNull()
  })

  it("foldAll folds the newest too — a stored thread with live turns under it", () => {
    const { container } = render(<AskThread turns={turns} foldAll liveSince={null} onAsk={() => {}} onContinue={() => {}} />)
    expect(container.querySelectorAll(".ath-fold")).toHaveLength(2)
    expect(container.querySelectorAll(".ath-ans")).toHaveLength(0)
  })

  it("draws questions sent mid-answer at once, as waiting lines", () => {
    render(<AskThread turns={turns} waiting={["Third?"]} liveSince={null} onAsk={() => {}} onContinue={() => {}} />)
    expect(screen.getByText("Third?")).toBeTruthy()
    expect(screen.getByText("Next in line")).toBeTruthy()
  })

  it("only the newest answer is a live region; a reopened old answer is not announced", () => {
    const { container } = render(<AskThread turns={turns} liveSince={null} onAsk={() => {}} onContinue={() => {}} />)
    fireEvent.click(container.querySelector(".ath-fold")!)
    const answers = [...container.querySelectorAll(".ath-ans")]
    expect(answers.map((a) => a.getAttribute("aria-live"))).toEqual([null, "polite"])
  })

  it("keeps the room under the answer after it settles, so a short answer does not pull the page up", () => {
    const asking: ThreadTurn[] = [{ id: "a", question: "First?", state: { status: "asking", question: "First?", steps: [] } }]
    const { container, rerender } = render(<AskThread turns={asking} liveSince={Date.now()} onAsk={() => {}} onContinue={() => {}} />)
    expect(container.querySelector(".ath-tail")).toBeTruthy()
    rerender(<AskThread turns={[{ id: "a", question: "First?", state: answered() }]} liveSince={null} onAsk={() => {}} onContinue={() => {}} />)
    expect(container.querySelector(".ath-tail")).toBeTruthy()
    // A thread opened from history, never asked in, has none.
    cleanup()
    const stored = render(<AskThread turns={turns} liveSince={null} onAsk={() => {}} onContinue={() => {}} />)
    expect(stored.container.querySelector(".ath-tail")).toBeNull()
  })

  it("does not re-render a settled answer when the same state object comes back", () => {
    const state = answered()
    const t1: ThreadTurn[] = [{ id: "a", question: "First?", state }, { id: "b", question: "Live?", state: { status: "asking", question: "Live?", steps: [] } }]
    const { container, rerender } = render(<AskThread turns={t1} liveSince={Date.now()} onAsk={() => {}} onContinue={() => {}} />)
    fireEvent.click(container.querySelector(".ath-fold")!)
    const hero = container.querySelector(".ath-hero__v")
    const t2: ThreadTurn[] = [t1[0], { id: "b", question: "Live?", state: { status: "asking", question: "Live?", steps: [{ tool: "getPnlSummary", state: "reading" }] } }]
    rerender(<AskThread turns={t2} liveSince={Date.now()} onAsk={() => {}} onContinue={() => {}} />)
    // Same DOM node: React kept the memoised subtree.
    expect(container.querySelector(".ath-hero__v")).toBe(hero)
  })

  it("pairs a stored thread's questions with their answers", () => {
    const stored = [
      { id: "u1", role: "user", text: "How are sales?", read: [], shown: [], question: "", filed: null, scope: null, meta: null, at: new Date() },
      { id: "m1", role: "assistant", text: "Fine.", read: [], shown: [], question: "How are sales?", filed: null, scope: null, meta: null, at: new Date() },
    ] as unknown as AskTurn[]
    const out = turnsFromStored(stored)
    expect(out).toHaveLength(1)
    expect(out[0].question).toBe("How are sales?")
    expect(out[0].id).toBe("m1")
  })
})

describe("AskStart — Right now, from GET /api/chat/brief", () => {
  afterEach(() => forgetBrief())

  const brief = {
    asOf: "2026-12-20T20:00:00Z",
    items: [
      { id: "sales", value: "$1", label: "Sales so far today", sub: "ahead of last week", tone: "good", question: "How is today going?" },
      { id: "kept", value: "−$2", label: "Kept less this week", sub: "", tone: "bad", question: "Why did we keep less?" },
    ],
  }

  it("holds three rows of the same height while it loads, then draws the brief", async () => {
    let resolve!: (r: Response) => void
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>((r) => (resolve = r))))
    const { container } = render(<AskStart greeting="Good evening." onAsk={() => {}} />)
    expect(container.querySelectorAll(".ath-nowrow.is-ph")).toHaveLength(3)
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Good evening. What do you need to know?")
    await act(async () => resolve(new Response(JSON.stringify(brief), { status: 200 })))
    await waitFor(() => expect(container.querySelectorAll(".ath-nowrow:not(.is-ph)")).toHaveLength(2))
    expect(container.querySelector(".ath-nowrow__v")?.className).toContain("is-good")
    expect(fetch).toHaveBeenCalledWith("/api/chat/brief", expect.anything())
  })

  it("keeps the same three-row box from placeholder to brief, so Pick up does not move", async () => {
    let resolve!: (r: Response) => void
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>((r) => (resolve = r))))
    const { container } = render(<AskStart greeting="" onAsk={() => {}} />)
    const box = container.querySelector(".ath-now")
    await act(async () => resolve(new Response(JSON.stringify(brief), { status: 200 })))
    await waitFor(() => expect(container.querySelectorAll(".ath-nowrow:not(.is-ph)")).toHaveLength(2))
    // The same element (its min-height holds three rows: counter-components.css).
    expect(container.querySelector(".ath-now")).toBe(box)
  })

  it("tapping a row asks that row's own question", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(brief), { status: 200 })))
    const onAsk = vi.fn()
    render(<AskStart greeting="" onAsk={onAsk} />)
    fireEvent.click(await screen.findByText("Kept less this week"))
    expect(onAsk).toHaveBeenCalledWith("Why did we keep less?")
  })

  it("shows nothing — no example rows — when the brief fails or is empty", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("no", { status: 500 })))
    const { container } = render(<AskStart greeting="" onAsk={() => {}} />)
    await waitFor(() => expect(container.querySelectorAll(".ath-nowrow")).toHaveLength(0))
    expect(screen.queryByText(/Right now/)).toBeNull()
    cleanup()
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ asOf: "", items: [] }), { status: 200 })))
    const again = render(<AskStart greeting="" onAsk={() => {}} />)
    await waitFor(() => expect(again.container.querySelectorAll(".ath-nowrow")).toHaveLength(0))
    expect(screen.queryByText(/Right now/)).toBeNull()
  })

  it("Pick up where you left off lists named threads and opens one", () => {
    const onOpen = vi.fn()
    render(<PickUp items={[{ id: "t1", title: "Beef price" }, { id: "t2", title: null }]} onOpen={onOpen} />)
    expect(screen.getAllByRole("button")).toHaveLength(1)
    fireEvent.click(screen.getByRole("button", { name: "Beef price" }))
    expect(onOpen).toHaveBeenCalledWith("t1")
  })
})

describe("PhoneComposer — inside the bottom bar's slot", () => {
  it("draws in place when there is no slot, and sends what was typed", () => {
    const onSubmit = vi.fn()
    const { container } = render(<PhoneComposer placeholder="Ask anything" onSubmit={onSubmit} busy={false} onStop={() => {}} />)
    expect(container.querySelector(".ath-pcomp-fallback .ath-pcomp")).toBeTruthy()
    const input = screen.getByRole("textbox", { name: "Ask anything" })
    fireEvent.change(input, { target: { value: "How is today?" } })
    fireEvent.submit(input.closest("form")!)
    expect(onSubmit).toHaveBeenCalledWith("How is today?")
    expect((input as HTMLInputElement).value).toBe("")
  })

  it("portals into #m-ask-slot when the bar provides one", () => {
    const slot = document.createElement("div")
    slot.id = ASK_SLOT_ID
    document.body.appendChild(slot)
    const { container } = render(<PhoneComposer placeholder="Ask anything" onSubmit={() => {}} busy={false} onStop={() => {}} />)
    expect(container.querySelector(".ath-pcomp")).toBeNull()
    expect(slot.querySelector(".ath-pcomp textarea")).toBeTruthy()
  })

  it("moves into the slot when the slot arrives later, keeping the draft", async () => {
    const { container } = render(<PhoneComposer placeholder="Ask anything" onSubmit={() => {}} busy={false} onStop={() => {}} />)
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "half a question" } })
    const slot = document.createElement("div")
    slot.id = ASK_SLOT_ID
    await act(async () => {
      document.body.appendChild(slot)
    })
    await waitFor(() => expect(slot.querySelector("textarea")).toBeTruthy())
    expect(container.querySelector(".ath-pcomp-fallback")).toBeNull()
    expect((slot.querySelector("textarea") as HTMLTextAreaElement).value).toBe("half a question")
  })

  it("lifts the bar above the on-screen keyboard while the field has focus, and lets go after", () => {
    const listeners: Record<string, () => void> = {}
    const vv = {
      height: 500,
      offsetTop: 0,
      addEventListener: (t: string, fn: () => void) => (listeners[t] = fn),
      removeEventListener: vi.fn(),
    }
    vi.stubGlobal("visualViewport", vv)
    vi.stubGlobal("innerHeight", 800)
    let frames: FrameRequestCallback[] = []
    const flush = () => {
      const run = frames
      frames = []
      for (const f of run) f(0)
    }
    vi.stubGlobal("requestAnimationFrame", (fn: FrameRequestCallback) => frames.push(fn))
    vi.stubGlobal("cancelAnimationFrame", () => {})
    render(<PhoneComposer placeholder="Ask anything" onSubmit={() => {}} busy={false} onStop={() => {}} />)
    const input = screen.getByRole("textbox")
    act(() => input.focus())
    act(flush)
    expect(document.documentElement.style.getPropertyValue("--ath-kb")).toBe("300px")
    vv.height = 800
    act(() => {
      listeners.resize()
      listeners.scroll()
    })
    expect(frames).toHaveLength(1) // one write per frame, however many events
    act(flush)
    expect(document.documentElement.style.getPropertyValue("--ath-kb")).toBe("0px")
    act(() => input.blur())
    expect(document.documentElement.style.getPropertyValue("--ath-kb")).toBe("")
    expect(vv.removeEventListener).toHaveBeenCalledWith("resize", expect.any(Function))
  })

  it("does nothing about the keyboard where visualViewport is missing", () => {
    vi.stubGlobal("visualViewport", undefined)
    render(<PhoneComposer placeholder="Ask anything" onSubmit={() => {}} busy={false} onStop={() => {}} />)
    act(() => screen.getByRole("textbox").focus())
    expect(document.documentElement.style.getPropertyValue("--ath-kb")).toBe("")
  })

  it("never blocks typing while an answer streams: Stop only when the box is empty", () => {
    const onStop = vi.fn()
    const onSubmit = vi.fn()
    render(<PhoneComposer placeholder="Ask a follow-up" onSubmit={onSubmit} busy onStop={onStop} />)
    fireEvent.click(screen.getByRole("button", { name: "Stop the answer" }))
    expect(onStop).toHaveBeenCalled()
    const input = screen.getByRole("textbox")
    fireEvent.change(input, { target: { value: "and next?" } })
    fireEvent.click(screen.getByRole("button", { name: "Send" }))
    expect(onSubmit).toHaveBeenCalledWith("and next?")
  })
})

describe("Past answers grouping", () => {
  it("groups Today / This week / Earlier, newest first", () => {
    const today = new Date(2026, 11, 20, 18)
    const at = (d: number) => ({ updatedAt: new Date(2026, 11, d, 12) })
    expect(groupPast([at(20), at(18), at(15), at(1)], today).map((g) => [g.label, g.items.length])).toEqual([
      ["Today", 1],
      ["This week", 2],
      ["Earlier", 1],
    ])
  })
})
