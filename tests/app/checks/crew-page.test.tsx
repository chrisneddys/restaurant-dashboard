// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest"
import { act, fireEvent, render, screen } from "@testing-library/react"

/** Crew & PINs: PINs stay hidden until asked for, one switch covers both stores, and a failed save is put back. */

const saves = vi.hoisted(() => ({
  setPersonActive: vi.fn(), setPersonCanCount: vi.fn(), savePerson: vi.fn(), changeCrewPin: vi.fn(), undoPersonOff: vi.fn(), getLatestFromHarri: vi.fn(),
}))
vi.mock("@/lib/counter/actions/checks-crew", () => saves)
vi.mock("@/lib/counter/actions/checks", () => ({ addCrewMember: vi.fn(), emailCrewPin: vi.fn() }))
vi.mock("@/styles/counter-checks-crew.css", () => ({}))
vi.mock("@/styles/counter-checks-kit.css", () => ({}))
vi.mock("next/navigation", () => ({
  usePathname: () => "/dashboard/checks/crew",
  useSearchParams: () => new URLSearchParams(window.location.search),
  useRouter: () => ({ push: () => { throw new Error("went to the server") }, prefetch: () => {} }),
}))

import { ChecksCrewClient } from "@/app/dashboard/(counter)/checks/crew/checks-crew-client"
import type { CrewPageData } from "@/lib/counter/adapters/checks-crew"
import type { CrewPerson, CrewSpot } from "@/lib/checks/crew-people"
import { ready } from "@/lib/counter/section-data"

const spot = (o: Partial<CrewSpot>): CrewSpot => ({
  crewId: "a", storeId: "g", store: "Glendale", phone: "+18185550123", email: "", pin: "4829", active: true, canCount: true, offReason: null, emailedAt: null, link: "https://x/checks/g", ...o,
})
const person = (o: Partial<CrewPerson>): CrewPerson => ({
  id: "a", firstName: "Ana", lastName: "Ruiz", email: "", phone: "+18185550123", fromHarri: true, isNew: false,
  spots: [spot({})], last: "Last night", longAgo: false, mornings: [], nights: ["2026-12-23"], ...o,
})
const data: CrewPageData = {
  stores: [{ id: "g", name: "Glendale" }, { id: "h", name: "Hollywood" }],
  people: [
    person({}),
    person({ id: "k1", firstName: "Kevin", lastName: "Brown", spots: [spot({ crewId: "k1", pin: "7391" }), spot({ crewId: "k2", storeId: "h", store: "Hollywood", pin: "2846" })] }),
    person({ id: "o", firstName: "Omar", lastName: "Diaz", spots: [spot({ crewId: "o", pin: null, active: false, offReason: "Left in Harri" })] }),
  ],
  harri: [{ storeId: "g", linked: true, checkedMinAgo: 30 }, { storeId: "h", linked: true, checkedMinAgo: 90 }],
  emailReady: true,
  days: Array.from({ length: 14 }, (_, i) => `2026-12-${11 + i}`),
}
const open = async (query = "") => {
  window.history.replaceState(null, "", `/dashboard/checks/crew${query}`)
  const page = render(<ChecksCrewClient sections={{ crew: ready(data) }} />)
  // The person behind a row is a file of its own.
  await act(() => vi.dynamicImportSettled())
  return page
}
const click = (el: HTMLElement) => act(async () => void fireEvent.click(el))

beforeEach(() => {
  for (const f of Object.values(saves)) f.mockReset().mockResolvedValue({ ok: true })
})

describe("Crew & PINs", () => {
  it("shows no PIN until it is asked for, and keeps people who are off behind Show all", async () => {
    const { container } = await open()
    expect(container.textContent).not.toContain("4829")
    expect(screen.getByText("2 people can sign in.")).toBeTruthy()
    expect(screen.queryByRole("button", { name: /Omar Diaz/ })).toBeNull()
    await click(screen.getByRole("button", { name: "Show PINs" }))
    expect(container.textContent).toContain("7391 / 2846")
    await click(screen.getByRole("button", { name: "Show all 3" }))
    expect(screen.getByRole("button", { name: /Omar Diaz/ })).toBeTruthy()
  })

  it("switches a two-store person off at both stores in one save, and Undo gives the same PINs back", async () => {
    await open("?person=k2")
    await click(screen.getByRole("switch", { name: /Can sign in/ }))
    expect(saves.setPersonActive).toHaveBeenCalledExactlyOnceWith({ crewIds: ["k1", "k2"], active: false })
    expect(screen.getByText(/can’t sign in any more, at both stores/)).toBeTruthy()
    await click(screen.getByRole("button", { name: "Undo" }))
    expect(saves.undoPersonOff).toHaveBeenCalledWith([
      { crewId: "k1", pin: "7391", canCount: true },
      { crewId: "k2", pin: "2846", canCount: true },
    ])
  })

  it("puts the switch back and says why when the save is refused", async () => {
    saves.setPersonActive.mockResolvedValue({ ok: false, error: "Forbidden" })
    await open("?person=a")
    await click(screen.getByRole("switch", { name: /Can sign in/ }))
    expect(screen.getByRole("switch", { name: /Can sign in/ }).getAttribute("aria-checked")).toBe("true")
    expect(screen.getByRole("alert").textContent).toContain("Forbidden")
  })

  it("offers to add whoever the search can't find", async () => {
    await open()
    fireEvent.change(screen.getByPlaceholderText("Find someone"), { target: { value: "carla" } })
    await click(screen.getByRole("button", { name: "Add carla" }))
    expect(screen.getByDisplayValue("Carla")).toBeTruthy()
  })

  it("asks Harri once for each store and names who is new and who is gone", async () => {
    saves.getLatestFromHarri
      .mockResolvedValueOnce({ ok: true, store: "Glendale", added: ["Dee"], gone: [], note: null })
      .mockResolvedValueOnce({ ok: true, store: "Hollywood", added: [], gone: ["Ben"], note: null })
    await open()
    expect(screen.getByText("Last checked 2 hours ago")).toBeTruthy()
    await click(screen.getByRole("button", { name: /Get the latest from Harri/ }))
    expect(saves.getLatestFromHarri.mock.calls).toEqual([[{ storeId: "g" }], [{ storeId: "h" }]])
    expect(screen.getByText("Dee is new at Glendale. Ben is gone from Hollywood.")).toBeTruthy()
    expect(screen.getByText("Harri is up to date")).toBeTruthy()
  })

  it("keeps one store's news, without saying all is up to date, when the other doesn't answer", async () => {
    saves.getLatestFromHarri
      .mockResolvedValueOnce({ ok: true, store: "Glendale", added: ["Dee"], gone: [], note: null })
      .mockRejectedValueOnce(new Error("offline"))
    await open()
    await click(screen.getByRole("button", { name: /Get the latest from Harri/ }))
    expect(screen.getByText("Dee is new at Glendale.")).toBeTruthy()
    expect(screen.queryByText("Harri is up to date")).toBeNull()
    expect(screen.getByRole("alert").textContent).toContain("Hollywood didn’t update")
  })
})
