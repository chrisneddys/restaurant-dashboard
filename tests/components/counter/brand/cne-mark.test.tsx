// @vitest-environment jsdom
import { describe, it, expect, afterEach } from "vitest"
import { cleanup, render, screen } from "@testing-library/react"
import { CneMark } from "@/components/counter/brand/cne-mark"

afterEach(cleanup)

describe("CneMark", () => {
  it("is one image named CNE AI, its letters decorative", () => {
    render(<CneMark height={24} />)
    const mark = screen.getByRole("img", { name: "CNE AI" })
    const imgs = mark.querySelectorAll("img")
    expect([...imgs].map((i) => i.getAttribute("src"))).toEqual([
      "/brand/cne-c.webp",
      "/brand/cne-n.webp",
      "/brand/cne-e.webp",
    ])
    for (const img of imgs) expect(img.getAttribute("alt")).toBe("")
    expect(mark.textContent).toBe("AI")
  })

  it("gives every letter its real size, so nothing shifts as they load; the N at 63%", () => {
    render(<CneMark height={100} />)
    const [c, n, e] = screen.getByRole("img", { name: "CNE AI" }).querySelectorAll("img")
    expect([c.getAttribute("width"), c.getAttribute("height")]).toEqual(["53", "100"])
    expect([n.getAttribute("width"), n.getAttribute("height")]).toEqual(["47", "63"])
    expect([e.getAttribute("width"), e.getAttribute("height")]).toEqual(["51", "100"])
  })

  it("sizes by its height alone and drops the tag on request", () => {
    render(<CneMark height={40} ai={false} className="x" />)
    const mark = screen.getByRole("img", { name: "CNE AI" })
    expect(mark.style.height).toBe("40px")
    expect(mark.style.fontSize).toBe("40px")
    expect(mark.className).toBe("cne-mark x")
    expect(mark.querySelector(".cne-mark__ai")).toBeNull()
  })

  it("says which motion it is in, and nothing when still", () => {
    const { rerender } = render(<CneMark height={24} />)
    expect(screen.getByRole("img").hasAttribute("data-motion")).toBe(false)
    for (const m of ["breathe", "hop", "talk"] as const) {
      rerender(<CneMark height={24} motion={m} />)
      expect(screen.getByRole("img").getAttribute("data-motion")).toBe(m)
    }
  })
})
