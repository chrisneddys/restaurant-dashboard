// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { CrewCheckClient, T } from "@/app/checks/[code]/crew-check-client"
import type { CrewView } from "@/lib/checks/crew"

/**
 * A task with tickable steps (2026-12-18, Glendale's 9 am "Set up kitchen"):
 * the task shows how many steps and a button to open them; tapping the task
 * opens the steps instead of ticking it; each step is its own tick, sent as
 * "<task id>#<step>"; headings are not steps; temperatures get a tag.
 */

const now = Date.now()
const item = (id: string, en: string) => ({ id, en, es: `${en} (es)`, photoRequired: false, help: null })
const view = (): CrewView => {
  const v: Omit<CrewView, "open"> = {
  store: { name: "Chris N Eddys - Glendale" },
  day: "2026-12-02",
  rows: [
    { kind: "EVENING", label: { en: "Night", es: "Noche" }, opensLabel: "4:00 pm", submitLabel: "4:00 pm – 2:00 am", status: "open", doneBy: null, doneAt: null, late: 0, autoClosed: false, tasksDone: 0, tasksTotal: 0 },
  ] as unknown as CrewView["rows"],
  active: {
    kind: "EVENING",
    day: "2026-12-02",
    label: { en: "Night", es: "Noche" },
    submitFrom: now - 3_600_000,
    dueAt: now + 3 * 3_600_000,
    closesAt: now + 3 * 3_600_000,
    canSubmit: true,
    submitFromLabel: "4:00 pm",
    dueLabel: "2:00 am",
    sections: [
      { id: "foh", en: "Front of house closing", es: "Cierre del comedor", items: [item("a", "Lock the front door"), item("b", "Turn off the TVs")] },
      { id: "kit", en: "Kitchen closing", es: "Cierre de cocina", items: [{ ...item("c", "Set up kitchen"), help: { en: ["# Turn on", "Turn on the main grill to 375°", "Turn on the hood"], es: [], photos: [], ticks: true } }] },
    ],
    marks: [{ itemId: "c#1", done: true, note: null, by: "Ana", at: "9:05 am", hasPhoto: false, markId: "m1" }],
    people: ["Ana"],
    practice: false, chat: { fresh: 0, mark: "" },
  },
  next: null,
  closedToday: false,
  practice: false,
  practiceSince: null,
  serverNow: now,
  version: "v1",
  }
  return { ...v, open: v.active ? [v.active] : [] }
}

const fetchMock = vi.fn()
const scrollIntoView = vi.fn()
beforeEach(() => {
  localStorage.clear()
  fetchMock.mockReset()
  fetchMock.mockImplementation(async (url: string) =>
    String(url).endsWith("/pin")
      ? new Response(JSON.stringify({ pass: "p1", name: "Mia Lopez", firstName: "Mia", startedAt: now }), { status: 200 })
      : new Response(JSON.stringify({ unchanged: true }), { status: 200 }),
  )
  vi.stubGlobal("fetch", fetchMock)
  Element.prototype.scrollIntoView = scrollIntoView
  window.scrollTo = vi.fn() as typeof window.scrollTo
  scrollIntoView.mockReset()
})
afterEach(() => {
  vi.unstubAllGlobals()
})

async function openList() {
  render(<CrewCheckClient code="glendale-abc123" initial={view()} />)
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: /Night/ }))
  })
  for (const d of ["1", "2", "3", "4"]) {
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: d }))
    })
  }
  return screen.getByRole("button", { name: T.en.menu })
}

/** One section shows at a time, so the kitchen's task is behind its tab. */
async function openKitchen() {
  await openList()
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: /^Kitchen closing/ }))
  })
}

describe("tickable steps inside a task", () => {
  it("opens the steps from the task and sends each step as its own tick", async () => {
    await openKitchen()
    const task = screen.getByRole("button", { name: /^Set up kitchen/ })
    expect(task.textContent).toContain("1 of 2 steps")
    expect(task.getAttribute("aria-expanded")).toBe("false")
    await act(async () => {
      fireEvent.click(task)
    })
    const group = screen.getByRole("group", { name: "Set up kitchen" })
    expect(within(group).getByText("Turn on")).toBeTruthy()
    const grill = within(group).getByRole("button", { name: /main grill/ })
    expect(grill.querySelector(".crw__temp")?.textContent).toBe("375°")
    expect(within(group).getByRole("button", { name: /hood/ }).getAttribute("aria-pressed")).toBe("true")
    // The task itself was not ticked by opening it.
    expect(fetchMock.mock.calls.some((c) => String(c[0]).endsWith("/mark"))).toBe(false)
    await act(async () => {
      fireEvent.click(grill)
    })
    const sent = fetchMock.mock.calls.filter((c) => String(c[0]).endsWith("/mark")).map((c) => (c[1] as RequestInit).body as FormData)
    expect(sent.map((f) => [f.get("itemId"), f.get("done")])).toEqual([["c#0", "1"]])
  })

  it("lets the task's own tap through once every step is ticked", async () => {
    // The server answers the step tick with the list showing it done.
    const after = view()
    after.active!.marks.push({ itemId: "c#0", done: true, note: null, by: "Mia", at: "9:06 am", hasPhoto: false, markId: "m2" })
    after.open = [after.active!]
    fetchMock.mockImplementation(async (url: string) =>
      String(url).endsWith("/pin")
        ? new Response(JSON.stringify({ pass: "p1", name: "Mia Lopez", firstName: "Mia", startedAt: now }), { status: 200 })
        : String(url).endsWith("/mark")
          ? new Response(JSON.stringify({ ok: true, view: after }), { status: 200 })
          : new Response(JSON.stringify({ unchanged: true }), { status: 200 }),
    )
    await openKitchen()
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /^Set up kitchen/ }))
    })
    await act(async () => {
      fireEvent.click(within(screen.getByRole("group", { name: "Set up kitchen" })).getByRole("button", { name: /main grill/ }))
    })
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /^Set up kitchen/ }))
    })
    const sent = fetchMock.mock.calls.filter((c) => String(c[0]).endsWith("/mark")).map((c) => ((c[1] as RequestInit).body as FormData).get("itemId"))
    expect(sent).toEqual(["c#0", "c"])
  })

  it("never clears a ticked step on one tap: undo is a second tap in the sheet", async () => {
    await openKitchen()
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /^Set up kitchen/ }))
    })
    const marks = () =>
      fetchMock.mock.calls
        .filter((c) => String(c[0]).endsWith("/mark"))
        .map((c) => (c[1] as RequestInit).body as FormData)
        .map((f) => [f.get("itemId"), f.get("done"), f.get("seen")])
    await act(async () => {
      fireEvent.click(within(screen.getByRole("group", { name: "Set up kitchen" })).getByRole("button", { name: /hood/ }))
    })
    expect(marks()).toEqual([])
    // Ana ticked it, so the sheet says so, and only this button takes it back.
    const undo = await waitFor(() => screen.getByRole("button", { name: T.en.undoTheirs("Ana") }))
    await act(async () => {
      fireEvent.click(undo)
    })
    await waitFor(() => expect(marks()).toEqual([["c#1", "0", "m1"]]))
  })
})

describe("a tick the server could not take (#460)", () => {
  /** `/mark` answers these in turn, then says yes. */
  const answers = (...list: Array<{ status: number; error?: string }>) =>
    fetchMock.mockImplementation(async (url: string) => {
      if (String(url).endsWith("/pin")) {
        return new Response(JSON.stringify({ pass: "p1", name: "Mia Lopez", firstName: "Mia", startedAt: now }), { status: 200 })
      }
      if (String(url).endsWith("/mark")) {
        const a = list.shift() ?? { status: 200 }
        return new Response(JSON.stringify(a.error ? { error: a.error } : { ok: true, view: view() }), { status: a.status })
      }
      return new Response(JSON.stringify({ unchanged: true }), { status: 200 })
    })
  const marks = () =>
    fetchMock.mock.calls.filter((c) => String(c[0]).endsWith("/mark")).map((c) => ((c[1] as RequestInit).body as FormData).get("itemId"))
  const tapDoor = async () => {
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /^Lock the front door/ }))
    })
  }
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  for (const a of [{ status: 429, error: "Too many tries" }, { status: 500, error: "Could not save" }]) {
    it(`keeps the tick after a ${a.status} and sends it again by itself`, async () => {
      answers(a, a)
      await openList()
      await tapDoor()
      expect(screen.getByRole("button", { name: /^Lock the front door/ }).getAttribute("aria-pressed")).toBe("true")
      expect(screen.queryByText(a.error)).toBeNull()
      await act(async () => {
        await vi.advanceTimersByTimeAsync(12_000)
      })
      // Two answers of no, then the third try is saved and nothing more is sent.
      expect(marks()).toEqual(["a", "a", "a"])
    })
  }

  it("never sends another person's waiting tick, and says whose it is", async () => {
    answers()
    const key = "checks.queue.glendale-abc123.EVENING.2026-12-02.Ana Ruiz"
    localStorage.setItem(key, JSON.stringify([{ itemId: "b", done: true }]))
    await openList()
    expect(screen.getByText(T.en.leftBy(1, "Ana Ruiz"))).toBeTruthy()
    await tapDoor()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6_000)
    })
    expect(marks()).toEqual(["a"])
    expect(localStorage.getItem(key)).toContain('"b"')
  })

  it("keeps the tick for its own person when the PIN has timed out", async () => {
    answers(...Array.from({ length: 5 }, () => ({ status: 401, error: "Enter your PIN again" })))
    await openList()
    await tapDoor()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_000)
    })
    // Signed out, with the tick still on the phone under their name.
    expect(screen.queryByRole("button", { name: /Lock the front door/ })).toBeNull()
    expect(localStorage.getItem("checks.queue.glendale-abc123.EVENING.2026-12-02.Mia Lopez")).toContain('"a"')
  })

  it("still drops a tick the app says no to", async () => {
    answers({ status: 409, error: "This check is closed" })
    await openList()
    await tapDoor()
    expect(screen.getByText("This check is closed")).toBeTruthy()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6_000)
    })
    expect(marks()).toEqual(["a"])
  })
})
