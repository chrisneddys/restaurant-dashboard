// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest"
import { act, fireEvent, render, screen } from "@testing-library/react"

/** Links & email: nothing is deleted or switched off without a plain warning first, and printing makes one sheet per store. */

const saves = vi.hoisted(() => ({ rotateCheckLink: vi.fn(), saveCheckReportEmails: vi.fn(), saveCheckPhotoKeepDays: vi.fn() }))
vi.mock("@/lib/counter/actions/checks", () => saves)
vi.mock("next/font/local", () => ({ default: () => ({ variable: "font" }) }))
vi.mock("@/styles/counter-checks-links.css", () => ({}))
vi.mock("@/styles/counter-checks-kit.css", () => ({}))
vi.mock("next/navigation", () => ({
  usePathname: () => "/dashboard/checks/posters",
  useSearchParams: () => new URLSearchParams(window.location.search),
  useRouter: () => ({ push: () => { throw new Error("went to the server") }, prefetch: () => {} }),
}))

import { ChecksPostersClient } from "@/app/dashboard/(counter)/checks/posters/checks-posters-client"
import type { LinksData } from "@/lib/counter/adapters/checks-links"
import { ready } from "@/lib/counter/section-data"

const store = (id: string, name: string) => ({ id, name: `Chris N Eddy's - ${name}`, link: `https://x/checks/${id}`, qr: { size: 1, cells: "1" }, windows: [] })
const data: LinksData = {
  stores: [store("g", "Glendale"), store("h", "Hollywood"), store("v", "Van Nuys")],
  reportEmails: ["a@x.com", "b@x.com"], emailReady: true, photoKeepDays: 90, today: "2026-12-24", example: { subject: "Example", html: "<p>Hi</p>" },
}
const open = (show = "") => {
  window.history.replaceState(null, "", `/dashboard/checks/posters${show && `?show=${show}`}`)
  return render(<ChecksPostersClient sections={{ links: ready(data) }} />)
}
const click = (el: HTMLElement) => act(async () => void fireEvent.click(el))
const press = (name: string | RegExp) => click(screen.getByRole("button", { name }))

beforeEach(() => {
  for (const f of Object.values(saves)) f.mockReset().mockResolvedValue({ ok: true })
})

describe("Links & email", () => {
  it("makes a new link only after the warning", async () => {
    open()
    await press("Make a new link")
    expect(screen.getByText(/already on a wall stops working/)).toBeTruthy()
    expect(saves.rotateCheckLink).not.toHaveBeenCalled()
    await press("Yes, make a new link")
    expect(saves.rotateCheckLink).toHaveBeenCalledExactlyOnceWith({ storeId: "g" })
    expect(screen.getByText("New link is ready")).toBeTruthy()
  })

  it("prints one sheet for one store and three for all, then takes them away", async () => {
    vi.useFakeTimers()
    const print = vi.spyOn(window, "print").mockImplementation(() => {})
    const sheets = () => document.querySelectorAll(".ck-printsheets .ck-letter").length
    open()
    fireEvent.click(screen.getByRole("button", { name: "Print poster" }))
    act(() => vi.advanceTimersByTime(200))
    expect([sheets(), print.mock.calls.length]).toEqual([1, 1])
    act(() => void window.dispatchEvent(new Event("afterprint")))
    expect(sheets()).toBe(0)
    fireEvent.click(screen.getByRole("button", { name: "Print all 3 posters" }))
    fireEvent.click(screen.getByRole("button", { name: "Print" }))
    act(() => vi.advanceTimersByTime(200))
    expect(sheets()).toBe(3)
    act(() => void window.dispatchEvent(new Event("afterprint")))
    vi.useRealTimers()
  })

  it("adds a good address, refuses a bad or repeated one, and takes one off with Undo", async () => {
    open("emails")
    const add = async (v: string) => {
      fireEvent.change(screen.getByLabelText("Add an email"), { target: { value: v } })
      await press("Add")
    }
    await add("nope")
    await add("A@x.com")
    expect(saves.saveCheckReportEmails).not.toHaveBeenCalled()
    await add("C@x.com")
    expect(saves.saveCheckReportEmails).toHaveBeenLastCalledWith({ emails: ["a@x.com", "b@x.com", "c@x.com"] })
    await press("Remove a@x.com")
    expect(saves.saveCheckReportEmails).toHaveBeenLastCalledWith({ emails: ["b@x.com"] })
    await press("Undo")
    expect(saves.saveCheckReportEmails).toHaveBeenLastCalledWith({ emails: ["a@x.com", "b@x.com"] })
  })

  it("says which photos go before a shorter time is saved, and refuses a number out of range", async () => {
    open("photos")
    await click(screen.getByRole("radio", { name: /^30 days/ }))
    expect(screen.getByText("Photos from before November 24 are deleted, starting tonight.")).toBeTruthy()
    expect(saves.saveCheckPhotoKeepDays).not.toHaveBeenCalled()
    await press("Save")
    expect(saves.saveCheckPhotoKeepDays).toHaveBeenLastCalledWith({ days: 30 })
    await click(screen.getByRole("radio", { name: /Another number/ }))
    fireEvent.change(screen.getByLabelText("Days to keep photos"), { target: { value: "2" } })
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull()
    expect(screen.getByRole("alert").textContent).toContain("Pick from 3 to 365")
  })
})
