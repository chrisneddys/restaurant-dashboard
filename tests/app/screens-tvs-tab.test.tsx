// @vitest-environment jsdom
/**
 * The Screens page's TVs tab: which TV runs which app and player, which are
 * behind, and Update now for one TV.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import "../setup/dialog-shim"

vi.mock("@/lib/counter/actions/screens", () => ({
  updateTvNow: vi.fn(async () => ({ ok: true })),
  identifyScreen: vi.fn(async () => ({ ok: true })),
}))

import { identifyScreen, updateTvNow } from "@/lib/counter/actions/screens"
import type { ScreenRow } from "@/lib/counter/adapters/screens"
import { TvsTab } from "@/app/dashboard/(counter)/screens/tvs-tab"

const tv = (name: string, over: Partial<ScreenRow> = {}): ScreenRow => ({
  id: name.toLowerCase(),
  name,
  storeId: "st1",
  slides: [],
  times: [],
  onNow: null,
  device: "Tizen 7.0 · 1920x1080 · app 3.3.0 · player 6",
  state: "on",
  lastSeenAt: new Date().toISOString(),
  app: "3.3.0",
  player: "6",
  skipped: null,
  history: [],
  ...over,
})
const latest = { player: "6", app: "3.3.0" }
const named = (s: ScreenRow) => `Main St, ${s.name}`

beforeEach(() => vi.clearAllMocks())
afterEach(cleanup)

describe("the TVs tab", () => {
  it("says nothing needs you when every TV is on the newest player", () => {
    render(<TvsTab screens={[tv("Left"), tv("Right")]} latest={latest} fullName={named} />)
    expect(screen.getByText(/Every TV is up to date/)).toBeTruthy()
    expect(screen.getByText("2 of 2")).toBeTruthy()
  })

  it("names a TV that is behind, and Update now tells that TV", async () => {
    const right = tv("Right", { player: "5", device: "Tizen 7.0 · 1920x1080 · app 3.3.0 · player 5" })
    render(<TvsTab screens={[tv("Left"), right]} latest={latest} fullName={named} />)
    expect(screen.getByText("Main St, Right needs an update. It updates by itself at its next check-in.")).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: /Right/ }))
    const dlg = await screen.findByRole("dialog")
    fireEvent.click(within(dlg).getByRole("button", { name: "Update now" }))
    await waitFor(() => expect(updateTvNow).toHaveBeenCalledWith("right"))
  })

  it("a TV on the app from before says it needs the new app once, and offers no Update now", async () => {
    const old = tv("Old", { app: null, player: null, device: "Tizen 7.0 · 1920x1080" })
    render(<TvsTab screens={[tv("Left"), old]} latest={latest} fullName={named} />)
    expect(screen.getByText(/needs the new app installed once/)).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: /Old/ }))
    const dlg = await screen.findByRole("dialog")
    expect(within(dlg).queryByRole("button", { name: "Update now" })).toBeNull()
  })

  it("names several TVs on the old app in plain words", () => {
    const old = (n: string) => tv(n, { app: null, player: null, device: "Tizen 7.0 · 1920x1080" })
    render(<TvsTab screens={[old("Left"), old("Right")]} latest={latest} fullName={named} />)
    expect(screen.getByText("2 TVs need the new app installed once. After that, they update themselves.")).toBeTruthy()
  })

  it("a TV that has never checked in is waiting, not on the old app", () => {
    const fresh = tv("New", { app: null, player: null, device: null, state: "waiting", lastSeenAt: null })
    render(<TvsTab screens={[fresh]} latest={latest} fullName={named} />)
    expect(screen.queryByText(/needs the new app/)).toBeNull()
    expect(screen.getByRole("button", { name: /New, Not seen yet/ })).toBeTruthy()
  })

  it("Update now still works from the keyboard after a touch", async () => {
    const right = tv("Right", { player: "5" })
    render(<TvsTab screens={[right]} latest={latest} fullName={named} />)
    fireEvent.click(screen.getByRole("button", { name: /Right/ }))
    const btn = within(await screen.findByRole("dialog")).getByRole("button", { name: "Update now" })
    fireEvent.pointerDown(btn, { pointerType: "touch" })
    fireEvent.pointerUp(btn, { pointerType: "touch" })
    fireEvent.click(btn)
    expect(updateTvNow).not.toHaveBeenCalled()
    fireEvent.click(btn)
    await waitFor(() => expect(updateTvNow).toHaveBeenCalledWith("right"))
  })

  it("a browser showing /tv has a player but no app, and is judged by its player", () => {
    const browser = tv("Office", { app: null, player: "6", device: "Browser · 1920x1080 · player 6" })
    render(<TvsTab screens={[browser]} latest={latest} fullName={named} />)
    expect(screen.queryByText(/needs the new app/)).toBeNull()
    expect(screen.getByText(/Every TV is up to date/)).toBeTruthy()
  })

  it("a TV that undid an update says so, and offers no Update now", async () => {
    const back = tv("Right", { player: "5", skipped: "6", device: "Tizen 7.0 · 1920x1080 · app 3.3.0 · player 5 · skipped 6" })
    render(<TvsTab screens={[back]} latest={latest} fullName={named} />)
    fireEvent.click(screen.getByRole("button", { name: /Right/ }))
    const dlg = await screen.findByRole("dialog")
    expect(within(dlg).getByText(/last update didn't start on this TV/)).toBeTruthy()
    expect(within(dlg).queryByRole("button", { name: "Update now" })).toBeNull()
  })

  it("shows a TV's update history and can put its name up on it", async () => {
    const left = tv("Left", { history: [{ at: "2026-11-30T18:00:00.000Z", app: "3.3.0", player: "6" }] })
    render(<TvsTab screens={[left]} latest={latest} fullName={named} />)
    fireEvent.click(screen.getByRole("button", { name: /Left/ }))
    const dlg = await screen.findByRole("dialog")
    expect(within(dlg).getByText(/Updated to app 3\.3\.0 · player 6/)).toBeTruthy()
    fireEvent.click(within(dlg).getByRole("button", { name: "Show its name on the TV" }))
    await waitFor(() => expect(identifyScreen).toHaveBeenCalledWith("left"))
  })

  it("lists at most 8 TVs until Show all", () => {
    const many = Array.from({ length: 10 }, (_, i) => tv(`TV ${i + 1}`))
    render(<TvsTab screens={many} latest={latest} fullName={named} />)
    expect(screen.getAllByRole("button", { name: /^Main St, TV/ })).toHaveLength(8)
    fireEvent.click(screen.getByRole("button", { name: "Show all 10" }))
    expect(screen.getAllByRole("button", { name: /^Main St, TV/ })).toHaveLength(10)
  })
})
