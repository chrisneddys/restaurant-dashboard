// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { CrewCheckClient, T } from "@/app/checks/[code]/crew-check-client"
import type { ActiveCheck, CrewView } from "@/lib/checks/crew"
import { CREW_PASS_HEADER, type CheckChat, type CheckChatMessage } from "@/lib/checks/message-types"

/**
 * The conversation on the crew page (2026-12-24): before the PIN only a count
 * of the owner's messages, after it the unread ones open first, and a message
 * written with no signal is kept and sent again under the same id.
 */

const now = Date.now()
const item = (id: string, en: string, es: string) => ({ id, en, es, photoRequired: false, help: null })
const view = (fresh: number, mark = "m1"): CrewView => {
  const active: ActiveCheck = {
    kind: "EVENING",
    day: "2026-12-24",
    label: { en: "Night", es: "Noche" },
    submitFrom: now - 3_600_000,
    dueAt: now + 3 * 3_600_000,
    closesAt: now + 3 * 3_600_000,
    canSubmit: true,
    submitFromLabel: "4:00 pm",
    dueLabel: "2:00 am",
    sections: [
      { id: "foh", en: "Front of house", es: "Comedor", items: [item("a", "Lock the front door", "Cerrar la puerta")] },
      { id: "kit", en: "Kitchen", es: "Cocina", items: [item("g", "Scrape the grills", "Raspar las planchas")] },
    ],
    marks: [],
    people: [],
    practice: false,
    chat: { fresh, mark },
  }
  return {
    store: { name: "Chris N Eddys - Glendale" },
    day: "2026-12-24",
    rows: [
      { kind: "EVENING", label: active.label, opensLabel: "4:00 pm", submitLabel: "", status: "open", doneBy: null, doneAt: null, late: 0, autoClosed: false, tasksDone: 0, tasksTotal: 2 },
    ] as unknown as CrewView["rows"],
    active,
    open: [active],
    next: null,
    closedToday: false,
    practice: false,
    practiceSince: null,
    serverNow: now,
    version: "v1",
  }
}
const said = (id: string, over: Partial<CheckChatMessage> = {}): CheckChatMessage => ({
  id,
  fromOwner: true,
  mine: false,
  by: "Vardan V.",
  at: now - 60_000,
  day: "2026-12-24",
  text: "Get the corners too.",
  lang: "en",
  translation: "Limpien las esquinas también.",
  item: { id: "g", en: "Scrape the grills", es: "Raspar las planchas" },
  extra: false,
  photoRequired: false,
  photo: false,
  photoGone: false,
  ...over,
})
const chat = (seenTo = 0): CheckChat => ({
  kind: "EVENING",
  messages: [said("m1")],
  reads: seenTo ? [{ by: "Mia L.", owner: false, me: true, seenTo, readAt: seenTo }] : [],
  unread: seenTo ? 0 : 1,
})

let answer: CheckChat
let signal = true
const fetchMock = vi.fn()
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status })
const calls = (method: string) =>
  fetchMock.mock.calls.filter(([u, init]) => String(u).endsWith("/messages") && ((init as RequestInit | undefined)?.method ?? "GET") === method)
const sentIds = () => calls("POST").map(([, init]) => ((init as RequestInit).body as FormData).get("id"))

beforeEach(() => {
  localStorage.clear()
  answer = chat()
  signal = true
  fetchMock.mockReset()
  fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
    if (!signal) throw new TypeError("Failed to fetch")
    if (url.endsWith("/pin")) return json({ pass: "p1", name: "Mia L.", firstName: "Mia", startedAt: now })
    if (!url.endsWith("/messages")) return json({ unchanged: true })
    if (init?.method === "PUT") return json({ ok: true })
    if (init?.method !== "POST") return json({ chat: answer })
    const f = init.body as FormData
    return json({ message: said(String(f.get("id")), { fromOwner: false, mine: true, by: "Mia L.", at: Date.now(), text: String(f.get("text")), translation: null, item: null }) })
  })
  vi.stubGlobal("fetch", fetchMock)
  Element.prototype.scrollIntoView = vi.fn()
  window.scrollTo = vi.fn() as typeof window.scrollTo
})
afterEach(() => {
  vi.unstubAllGlobals()
})

async function signIn(v: CrewView) {
  render(<CrewCheckClient code="glendale-abc123" initial={v} />)
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: /Night/ }))
  })
  for (const d of ["1", "2", "3", "4"]) {
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: d }))
    })
  }
}
const write = async (text: string) => {
  await act(async () => {
    fireEvent.change(screen.getByRole("textbox"), { target: { value: text } })
  })
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: T.en.send }))
  })
}

describe("the crew conversation", () => {
  it("says only how many are new before the PIN, and asks for no text", async () => {
    render(<CrewCheckClient code="glendale-abc123" initial={view(2)} />)
    expect(screen.getByRole("button", { name: /Night/ }).textContent).toContain(`2 ${T.en.newMessages(2)}`)
    expect(document.body.textContent).not.toContain("corners")
    expect(calls("GET")).toHaveLength(0)
  })

  it("opens on the conversation when the owner wrote something unread, and says it was read", async () => {
    await signIn(view(1))
    await waitFor(() => expect(document.querySelector(".crw__chat")?.textContent).toContain("Get the corners too."))
    expect(new Headers((calls("GET")[0][1] as RequestInit).headers).get(CREW_PASS_HEADER)).toBe("p1")
    await waitFor(() => expect(calls("PUT")).toHaveLength(1), { timeout: 3000 })
    expect(JSON.parse(String((calls("PUT")[0][1] as RequestInit).body))).toEqual({ seenTo: answer.messages[0].at })
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: T.en.goToList }))
    })
    expect(document.querySelector(".crw__chat")).toBeNull()
  })

  it("opens on the list when everything was read, with the owner's words on the task", async () => {
    answer = chat(now)
    await signIn(view(1))
    expect(document.querySelector(".crw__chat")).toBeNull()
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: T.en.sectionTab("Kitchen", 1) }))
    })
    expect(screen.getByRole("button", { name: /Get the corners too\./ })).toBeTruthy()
  })

  it("jumps from a message's task card to the task on the list", async () => {
    await signIn(view(1))
    const card = await waitFor(() => within(document.querySelector<HTMLElement>(".crw__chat")!).getByRole("button", { name: /Scrape the grills/ }))
    await act(async () => {
      fireEvent.click(card)
    })
    expect(document.querySelector(".crw__chat")).toBeNull()
    expect(document.activeElement?.closest("li")?.id).toBe("crw-t-g")
  })

  it("keeps a message written with no signal and sends it again under the same id", async () => {
    await signIn(view(1))
    await waitFor(() => screen.getByRole("textbox"))
    signal = false
    await write("We need more degreaser")
    await waitFor(() => expect(screen.getByText(T.en.notSent)).toBeTruthy())
    const kept = Object.entries(localStorage).find(([k]) => k.startsWith("checks.messages."))!
    expect(kept[1]).toContain("We need more degreaser")
    expect(kept.join()).not.toContain("p1")
    signal = true
    await act(async () => {
      window.dispatchEvent(new Event("online"))
    })
    await waitFor(() => expect(screen.getByText(T.en.sent)).toBeTruthy())
    const ids = sentIds()
    expect(ids.length).toBeGreaterThan(1)
    expect(new Set(ids).size).toBe(1)
    expect(screen.getAllByText("We need more degreaser")).toHaveLength(1)
    expect(Object.keys(localStorage).some((k) => k.startsWith("checks.messages."))).toBe(false)
  })

  it("opens on today: read messages from earlier days fold away, one for a later day says so", async () => {
    answer = {
      ...chat(now - 60_000),
      messages: [
        said("old", { day: "2026-01-01", at: now - 5 * 86_400_000, text: "Old words", item: null }),
        said("new", { at: now, text: "New words", item: null }),
        said("next", { day: "2099-01-02", at: now - 30_000, text: "Next words", item: null }),
      ],
    }
    await signIn(view(1))
    const log = () => document.querySelector(".crw__log")!.textContent!
    await waitFor(() => expect(log()).toContain("New words"))
    expect(log()).not.toContain("Old words")
    expect(log().indexOf("Next words")).toBeGreaterThan(log().indexOf(T.en.forDay("Fri Jan 2")))
    expect(log().indexOf("New words")).toBeLessThan(log().indexOf("Next words"))
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: `${T.en.earlier} (1)` }))
    })
    expect(log()).toContain("Old words")
  })

  it("stops showing a request once its day is over, even if nobody read it", async () => {
    answer = { ...chat(), messages: [said("old", { day: "2026-12-23", at: now - 86_400_000, text: "Two more trays" })] }
    await signIn(view(0))
    // Opens on the list, with no count and nothing on the task.
    expect(document.querySelector(".crw__chat")).toBeNull()
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: T.en.sectionTab("Kitchen", 1) }))
    })
    expect(document.body.textContent).not.toContain("Two more trays")
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: T.en.messages }))
    })
    const log = () => document.querySelector(".crw__log")?.textContent ?? ""
    await waitFor(() => expect(log()).toContain(T.en.chatEmptyToday))
    expect(log()).not.toContain("Two more trays")
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: `${T.en.earlier} (1)` }))
    })
    expect(log()).toContain("Two more trays")
    expect(document.querySelector(".crw__newline")).toBeNull()
  })

  it("still sends what waits after the check closes under it", async () => {
    await signIn(view(1))
    await waitFor(() => screen.getByRole("textbox"))
    signal = false
    await write("Fryer 2 is leaking")
    await waitFor(() => expect(screen.getByText(T.en.notSent)).toBeTruthy())
    signal = true
    const was = fetchMock.getMockImplementation()!
    // The refresh that says it is closed also finds the signal back.
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) =>
      url.includes("/state") ? json({ view: { ...view(0), open: [], active: null, version: "v2" } }) : was(url, init),
    )
    const before = sentIds().length
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"))
    })
    await waitFor(() => expect(screen.queryByRole("textbox")).toBeNull())
    await waitFor(() => expect(sentIds().length).toBeGreaterThan(before))
    await waitFor(() => expect(Object.keys(localStorage).some((k) => k.startsWith("checks.messages."))).toBe(false))
  })

  it("reads the conversation again only when its mark changes", async () => {
    await signIn(view(1))
    await waitFor(() => screen.getByRole("textbox"))
    const n = calls("GET").length
    const poll = async (body: unknown) => {
      const was = fetchMock.getMockImplementation()!
      fetchMock.mockImplementation(async (url: string, init?: RequestInit) => (url.includes("/state") ? json(body) : was(url, init)))
      await act(async () => {
        document.dispatchEvent(new Event("visibilitychange"))
      })
    }
    await poll({ unchanged: true })
    await poll({ view: { ...view(1), version: "v2" } })
    expect(calls("GET")).toHaveLength(n)
    await poll({ view: { ...view(1, "m2"), version: "v3" } })
    await waitFor(() => expect(calls("GET")).toHaveLength(n + 1))
  })
})
