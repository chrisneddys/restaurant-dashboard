// @vitest-environment jsdom
/**
 * Which week an inventory is for, said before the first item (owner,
 * 2026-12-17): a late Monday inventory fills in the week that was never done,
 * and the person can say "No, this is for this week".
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { COUNT_TEXT, CountFlow } from "@/components/count-flow/count-flow"
import { pickedWeek, type CountApi } from "@/components/count-flow/api"
import type { CountWeekView } from "@/lib/inventory/count-week"
import { pretend } from "./count-flow-kit"

const late: CountWeekView = { endDay: "2026-12-13", late: true, switchTo: { week: "current", endDay: "2026-12-20" } }
const quiet: CountWeekView = { endDay: "2026-12-20", late: false, switchTo: null }

function show(week: CountWeekView, opts: { open?: boolean; lang?: "en" | "es"; setWeek?: CountApi["setWeek"] } = {}) {
  const p = pretend({ open: opts.open })
  const view = () => ({ ...p.view(), week })
  p.api.refresh.mockImplementation(async () => view())
  const api: CountApi = { ...p.api, ...(opts.setWeek ? { setWeek: opts.setWeek } : {}) }
  render(<CountFlow t={COUNT_TEXT[opts.lang ?? "en"]} firstName="Ana" initial={view()} api={api} onSignedOut={vi.fn()} />)
  return p
}

beforeEach(() => {
  window.scrollTo = vi.fn() as unknown as typeof window.scrollTo
})
afterEach(cleanup)

describe("the week banner", () => {
  it("says the week quietly in the normal case", () => {
    show(quiet)
    expect(screen.getByText("This inventory is for the week ending Sun Dec 20")).toBeTruthy()
    expect(screen.queryByText(/never done/)).toBeNull()
    expect(screen.queryByRole("button", { name: /^No, this is for/ })).toBeNull()
  })

  it("says a late inventory fills in last week, and switches before the first item", async () => {
    const p = show(late)
    expect(screen.getByText("This inventory is for the week ending Sun Dec 13")).toBeTruthy()
    expect(screen.getByText("Last week's inventory was never done, so this one fills it in.")).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "No, this is for this week" }))
    expect(screen.getByText("This inventory is for the week ending Sun Dec 20")).toBeTruthy()
    // And back.
    expect(screen.getByRole("button", { name: "No, this is for last week (ending Sun Dec 13)" })).toBeTruthy()
    // The save that opens the inventory carries the pick.
    fireEvent.click(screen.getByText("Start inventory"))
    await screen.findByRole("heading", { name: "Fries" })
    fireEvent.change(screen.getByLabelText("Cases"), { target: { value: "1" } })
    fireEvent.click(screen.getByText("Save and next"))
    await screen.findByRole("heading", { name: "Potato rolls" })
    expect(p.api.save.mock.calls[0][0]).toMatchObject({ countId: null, week: "current" })
  })

  it("asks the server to move an inventory already open", async () => {
    const setWeek = vi.fn<NonNullable<CountApi["setWeek"]>>(async () => ({ ok: true, week: { endDay: "2026-12-20", late: false, switchTo: { week: "previous", endDay: "2026-12-13" } } }))
    show(late, { open: true, setWeek })
    fireEvent.click(screen.getByRole("button", { name: "No, this is for this week" }))
    expect(await screen.findByText("This inventory is for the week ending Sun Dec 20")).toBeTruthy()
    expect(setWeek).toHaveBeenCalledWith("count1", "current")
  })

  it("says it in Spanish on a Spanish page", () => {
    show(late, { lang: "es" })
    expect(screen.getByText("Este inventario es de la semana que termina el domingo 13 de diciembre")).toBeTruthy()
    expect(screen.getByRole("button", { name: "No, es de esta semana" })).toBeTruthy()
  })
})

describe("the week banner as a live region", () => {
  it("announces the words, and keeps the button out of the live region", () => {
    show(late)
    const live = screen.getByText("This inventory is for the week ending Sun Dec 13").closest("[role=status]")
    expect(live).toBeTruthy()
    expect(live!.textContent).toContain("Last week's inventory was never done")
    expect(live!.querySelector("button")).toBeNull()
    const button = screen.getByRole("button", { name: "No, this is for this week" })
    expect(button.closest("[role=status]")).toBeNull()
  })
})

describe("pickedWeek", () => {
  it("swaps to the other week only when that is the pick", () => {
    expect(pickedWeek(late, null)).toBe(late)
    expect(pickedWeek(late, "previous")).toBe(late)
    expect(pickedWeek(late, "current")).toEqual({ endDay: "2026-12-20", late: false, switchTo: { week: "previous", endDay: "2026-12-13" } })
    expect(pickedWeek(quiet, "previous")).toBe(quiet)
    expect(pickedWeek(null, "current")).toBeNull()
  })
})
