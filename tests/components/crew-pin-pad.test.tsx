// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { Pin } from "@/app/checks/[code]/crew-pin"
import { T } from "@/app/checks/[code]/crew-strings"
import { CrewCountClient } from "@/app/checks/[code]/inventory/crew-count-client"
import { COUNT_TEXT } from "@/components/count-flow/text"

vi.mock("@/styles/crew-inventory.css", () => ({}))

/** Both crew sign-ins draw the one PIN screen; each keeps its own request and its own words. */
const fetchMock = vi.fn()
const answer = (status: number, body: unknown) => fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(body), { status }))
const type = (pin: string) =>
  [...pin].reduce((p, d) => p.then(() => act(async () => void fireEvent.click(screen.getByRole("button", { name: d })))), Promise.resolve())
const dots = () => screen.getByRole("status")

beforeEach(() => {
  localStorage.clear()
  fetchMock.mockReset()
  vi.stubGlobal("fetch", fetchMock)
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const onOk = vi.fn(async () => {})
const onBack = vi.fn()
const check = (lang: "en" | "es" = "en") =>
  render(<Pin code="gl" t={T[lang]} lang={lang} kind="night" what="Night" store="Glendale" onBack={onBack} onOk={onOk} />)

describe("the store check's PIN", () => {
  it("sends once on the fourth digit and turns green", async () => {
    check()
    answer(200, { pass: "p1", name: "Mia Lopez", firstName: "Mia", startedAt: 1 })
    await type("111")
    expect(fetchMock).not.toHaveBeenCalled()
    expect(dots().getAttribute("aria-label")).toBe("3 of 4 digits entered")
    await type("1")
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ pin: "1111", kind: "night" })
    expect(dots().dataset.state).toBe("ok")
    expect(onOk).toHaveBeenCalledWith(expect.objectContaining({ pass: "p1" }))
  })

  it("shakes and empties on a wrong PIN, says why in Spanish, and a new digit clears it", async () => {
    check("es")
    answer(401, { error: "That PIN isn't set up for Glendale." })
    await type("9999")
    expect(dots().dataset.state).toBe("refused")
    expect(dots().getAttribute("aria-label")).toMatch(/^0 de 4/)
    expect(screen.getByRole("alert").textContent).toBe("Ese PIN no está registrado en Glendale.")
    await type("1")
    expect(screen.getByRole("alert").textContent).toBe("")
  })

  it("does not call no signal a wrong PIN", async () => {
    check()
    fetchMock.mockRejectedValueOnce(new Error("offline"))
    await type("1111")
    expect(dots().dataset.state).toBe("typing")
    expect(screen.getByRole("alert").textContent).toBe(T.en.offline)
  })

  it("takes the keyboard, and Backspace, but not a browser shortcut", async () => {
    check()
    for (const key of ["1", "2", "Backspace"]) await act(async () => void fireEvent.keyDown(window, { key }))
    await act(async () => void fireEvent.keyDown(window, { key: "1", metaKey: true }))
    expect(dots().getAttribute("aria-label")).toBe("1 of 4 digits entered")
  })

  it("names the store, goes back, and still emails a forgotten PIN", async () => {
    check()
    expect(screen.getByText(/Glendale/).textContent).toBe("Night · Glendale")
    fireEvent.click(screen.getByRole("button", { name: "Back" }))
    expect(onBack).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole("button", { name: T.en.forgot }))
    answer(200, { email: "m***@x.test" })
    fireEvent.change(screen.getByLabelText(T.en.phoneLabel), { target: { value: "8185550147" } })
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: T.en.sendPin })))
    expect(fetchMock.mock.calls[0][0]).toBe("/api/checks/gl/forgot-pin")
    fireEvent.click(screen.getByRole("button", { name: T.en.backToPin }))
    expect(screen.getByRole("heading", { name: "Your PIN" })).toBeTruthy()
  })
})

describe("the inventory's PIN", () => {
  it("is the same screen with its own words, and says a wrong PIN in the page's language", async () => {
    localStorage.setItem("checks.lang", "es")
    render(<CrewCountClient code="gl" storeName="Glendale" />)
    expect(screen.getByRole("heading", { name: "Tu PIN" })).toBeTruthy()
    expect(screen.getByText(COUNT_TEXT.es.pinHelp)).toBeTruthy()
    expect(screen.getByText(/Glendale/).textContent).toBe("Inventario · Glendale")
    answer(401, { error: "x" })
    await type("9999")
    expect(screen.getByRole("alert").textContent).toBe(COUNT_TEXT.es.pinWrong)
    expect(dots().dataset.state).toBe("refused")
  })
})
