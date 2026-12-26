// @vitest-environment jsdom
// Store checks Today. Pinned: the picked check, day and tab live in the URL
// with no server trip; a message shows the moment it is sent and a resend
// keeps its id; a comment shows on its task; opening a conversation reads it.

import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const refresh = vi.fn()
vi.mock("@/styles/counter-checks-repeat.css", () => ({}))
vi.mock("next/navigation", async () => {
  const { useSyncExternalStore } = await import("react")
  let last = new URLSearchParams()
  const read = () => (last.toString() === new URLSearchParams(window.location.search).toString() ? last : (last = new URLSearchParams(window.location.search)))
  const sub = (f: () => void) => {
    window.addEventListener("popstate", f)
    return () => window.removeEventListener("popstate", f)
  }
  return { useRouter: () => ({ refresh, push: vi.fn(), prefetch: vi.fn() }), usePathname: () => "/dashboard/checks", useSearchParams: () => useSyncExternalStore(sub, read, read) }
})
// The conversation loads on its own; here it is simply there. The other lazy parts stay out.
const lazy = vi.hoisted(() => ({ chat: null as null | React.ComponentType<object> }))
vi.mock("next/dynamic", async () => {
  const { createElement } = await import("react")
  return { default: () => (props: object) => (lazy.chat && "chats" in props ? createElement(lazy.chat, props) : null) }
})
const addCheckRepeat = vi.hoisted(() => vi.fn())
vi.mock("@/lib/counter/actions/checks", () => ({ addCheckRepeat, setChecksPaused: vi.fn(), setStoreClosed: vi.fn(), reviewCheckPhotos: vi.fn(), reviewCheckPhoto: vi.fn() }))

import { ChecksBoard } from "@/app/dashboard/(counter)/checks/today/checks-board"
import { CheckChat } from "@/app/dashboard/(counter)/checks/today/check-chat"
import { readView, viewHref } from "@/app/dashboard/(counter)/checks/today/view"
import type { CheckChatMessage } from "@/lib/checks/message-types"
import type { CellView, TodayData } from "@/lib/counter/adapters/checks"

const NOW = Date.parse("2026-12-25T01:30:00Z")
const line = (itemId: string, item: string, done = false) => ({ itemId, item, done, by: done ? "Ana R" : null, at: done ? "5:33 pm" : null, late: false, note: null, photo: false, photoId: null })
const cell = (day: string, live: boolean, over: Partial<CellView> = {}): CellView =>
  ({
    kind: "EVENING", day, status: live ? "open" : "on_time", label: live ? "Open" : "On time", live, overdue: false, problem: false,
    tile: { tone: live ? "now" : "ok" }, done: 1, total: 2, missed: [], meta: null, by: "Ana R", submittedAt: live ? null : "1:35 am", autoClosed: false,
    dueLabel: "2:00 am", people: ["Ana R"], flags: [], photos: [], photosRemoved: 0, markPhotos: [], log: [], burst: null, onShift: [],
    tasks: [{ section: "Kitchen", items: [line("i1", "Fryer oil filtered", true), line("i2", "Grills scraped", !live)] }],
    plan: live ? [{ section: "Kitchen", items: [line("i1", "Fryer oil filtered", true), line("i2", "Grills scraped")] }] : null,
    ...over,
  }) as unknown as CellView
const said = (id: string, over: Partial<CheckChatMessage>): CheckChatMessage => ({
  id, fromOwner: false, mine: false, by: "Jose M.", at: NOW, day: "2026-12-24", text: "", lang: "en", translation: null, item: null, extra: false, photoRequired: false, photo: false, photoGone: false, ...over,
})

function data(messages: CheckChatMessage[] = [], unread = 0): TodayData {
  const today = cell("2026-12-24", true)
  return {
    day: "2026-12-24",
    columns: [{ kind: "EVENING", label: "Night" }],
    days: [
      { day: "2026-12-23", top: "Wed", date: 23, tone: "ok", sentence: "Every check was sent on time on Wednesday." },
      { day: "2026-12-24", top: "Today", date: 24, tone: "now", sentence: "Night checks are open." },
    ],
    stores: [
      {
        id: "st_1", name: "Hollywood", rate7: 100, preOpen: false, paused: null, closedToday: false, cells: [today],
        week: [{ day: "2026-12-23", top: "Wed", cells: [cell("2026-12-23", false)] }, { day: "2026-12-24", top: "Thu", cells: [today] }],
        writesTo: [{ day: "2026-12-24", label: "tonight's Night check" }],
        chats: [{ storeId: "st_1", kind: "EVENING", messages, reads: [], unread }],
      },
    ],
    missed: null,
    closedDays: { offers: [], set: [], stores: [] },
  } as unknown as TodayData
}

const posts: string[] = []
let failNext = false
const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
  if (init?.method === "POST") {
    const f = init.body as FormData
    posts.push(String(f.get("id")))
    if (failNext) {
      failNext = false
      throw new TypeError("Failed to fetch")
    }
    return Response.json({ message: said(String(f.get("id")), { fromOwner: true, mine: true, by: "Vardan V.", text: String(f.get("text")), item: f.get("itemId") ? { id: String(f.get("itemId")), en: "Grills scraped", es: null } : null }) })
  }
  return Response.json({ gen: null, chats: [] })
})

beforeEach(() => {
  lazy.chat = CheckChat as unknown as React.ComponentType<object>
  posts.length = 0
  failNext = false
  fetchMock.mockClear()
  vi.stubGlobal("fetch", fetchMock)
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }))
  window.history.replaceState(null, "", "/dashboard/checks")
})
afterEach(() => vi.unstubAllGlobals())

const tab = (name: RegExp) => within(screen.getByRole("group", { name: "Hollywood Night" })).getByRole("button", { name })

describe("Store checks Today", () => {
  it("keeps the picked check and tab in the URL, other parameters untouched, with no server trip", () => {
    const view = { check: { storeId: "st_1", day: "2026-12-23", kind: "EVENING" }, tab: "photos" as const, day: null }
    const href = viewHref("http://x/dashboard/checks?store=st_1", view)
    expect(href).toBe("/dashboard/checks?store=st_1&check=st_1~2026-12-23~EVENING&tab=photos")
    expect(readView(new URL(href, "http://x").searchParams)).toEqual(view)

    render(<ChecksBoard data={data()} />)
    fireEvent.click(screen.getByRole("button", { name: /^Wed/ }))
    expect(window.location.search).toContain("check=st_1~2026-12-23~EVENING")
    expect(screen.getByText("Every check was sent on time on Wednesday.")).toBeTruthy()
    fireEvent.click(tab(/Activity/))
    expect(window.location.search).toContain("tab=activity")
    expect(refresh).not.toHaveBeenCalled()
  })

  it("opens where a link points", () => {
    window.history.replaceState(null, "", "/dashboard/checks?check=st_1~now~EVENING&tab=messages")
    render(<ChecksBoard data={data([said("m1", { text: "Low on degreaser" })])} />)
    expect(within(screen.getByRole("log")).getByText("Low on degreaser")).toBeTruthy()
  })

  it("opens a conversation on today, with what was read on earlier days folded", () => {
    window.history.replaceState(null, "", "/dashboard/checks?check=st_1~now~EVENING&tab=messages")
    const old = said("m1", { day: "2026-12-22", at: NOW - 2 * 86_400_000, text: "Old words" })
    const { unmount } = render(<ChecksBoard data={data([old])} />)
    const log = () => screen.getByRole("log")
    expect(log().textContent).toContain("Today, Thu Dec 24")
    expect(log().textContent).toContain("No messages yet today.")
    expect(log().textContent).not.toContain("Old words")
    fireEvent.click(within(log()).getByRole("button", { name: "Earlier messages (1)" }))
    expect(log().textContent).toContain("Old words")
    unmount()
    // Not read yet: it shows whatever its day.
    render(<ChecksBoard data={data([old], 1)} />)
    expect(log().textContent).toContain("Old words")
  })

  it("shows a message at once, and sends a failed one again under the same id", async () => {
    window.history.replaceState(null, "", "/dashboard/checks?check=st_1~now~EVENING&tab=messages")
    render(<ChecksBoard data={data()} />)
    failNext = true
    const field = screen.getByRole("textbox")
    fireEvent.change(field, { target: { value: "Nice work" } })
    fireEvent.keyDown(field, { key: "Enter" })
    expect(within(screen.getByRole("log")).getByText("Nice work")).toBeTruthy()
    fireEvent.click(await screen.findByRole("button", { name: "Try again" }))
    await waitFor(() => expect(screen.queryByRole("button", { name: "Try again" })).toBeNull())
    await waitFor(() => expect(posts).toHaveLength(2))
    expect(posts[0]).toBe(posts[1])
    expect(within(screen.getByRole("log")).getAllByText("Nice work")).toHaveLength(1)
  })

  it("puts a repeating task on the days picked, not in the conversation, and keeps the words when it fails", async () => {
    window.history.replaceState(null, "", "/dashboard/checks?check=st_1~2026-12-24~EVENING&tab=messages")
    render(<ChecksBoard data={data()} />)
    fireEvent.click(screen.getByRole("button", { name: "Add a task or photo" }))
    fireEvent.click(screen.getByRole("menuitem", { name: /Extra task/ }))
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "Deep clean shake machine" } })
    fireEvent.click(screen.getByRole("radio", { name: "Certain days" }))
    // It starts on the day of the check it would go to: a Thursday.
    expect(screen.getByRole("button", { name: "Thu" }).getAttribute("aria-pressed")).toBe("true")
    fireEvent.click(screen.getByRole("button", { name: "Tue" }))
    addCheckRepeat.mockResolvedValueOnce({ ok: false, error: "Couldn't save. Try again." })
    const send = () => act(async () => void fireEvent.submit(screen.getByRole("textbox").closest("form")!))
    await send()
    expect(screen.getByRole("alert").textContent).toContain("Couldn't save")
    addCheckRepeat.mockResolvedValueOnce({ ok: true, first: "2026-12-24" })
    await send()
    expect(screen.getByRole("status").textContent).toContain("Added. Every Tue and Thu, starting Thu Dec 24.")
    const [a, b] = addCheckRepeat.mock.calls.map(([x]) => x)
    expect(b).toMatchObject({ storeId: "st_1", kind: "EVENING", text: "Deep clean shake machine", weekdays: [4, 2], monthDay: null, everyStore: false })
    expect(b.id).toBe(a.id)
    expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe("")
  })

  it("shows a comment on its task", async () => {
    render(<ChecksBoard data={data([said("m1", { fromOwner: true, mine: true, text: "Get the corners", item: { id: "i1", en: "Fryer oil filtered", es: null } })])} />)
    const oil = document.querySelector('[data-item="i1"]') as HTMLElement
    expect(oil.textContent).toContain("You: Get the corners")
    fireEvent.click(screen.getByRole("button", { name: "Comment on Grills scraped" }))
    fireEvent.change(screen.getByRole("textbox", { name: "Comment on Grills scraped" }), { target: { value: "Both sides" } })
    await act(async () => void fireEvent.submit(screen.getByRole("textbox").closest("form")!))
    expect((document.querySelector('[data-item="i2"]') as HTMLElement).textContent).toContain("You: Both sides")
    expect(posts).toHaveLength(1)
  })

  it("reads a conversation when it is opened, and its count goes", async () => {
    render(<ChecksBoard data={data([said("m1", { text: "Low on degreaser" })], 1)} />)
    expect(screen.getAllByLabelText("1 new").length).toBeGreaterThan(0)
    await act(async () => void fireEvent.click(tab(/Messages/)))
    expect(screen.queryByLabelText("1 new")).toBeNull()
    const put = fetchMock.mock.calls.find((c) => c[1]?.method === "PUT")
    expect(JSON.parse(String(put?.[1]?.body))).toEqual({ storeId: "st_1", kind: "EVENING", seenTo: NOW })
  })

  it("opens a check over the whole screen on a phone, and Back closes it", async () => {
    render(<ChecksBoard data={data()} phone />)
    expect(screen.queryByRole("group", { name: "Hollywood Night" })).toBeNull()
    fireEvent.click(screen.getByRole("button", { name: /Night/ }))
    expect(tab(/Tasks/)).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "Back" }))
    await waitFor(() => expect(screen.queryByRole("group", { name: "Hollywood Night" })).toBeNull())
    expect(window.location.search).not.toContain("check=")
  })
})
