import { describe, expect, it } from "vitest"
import { pinEmailContent } from "@/lib/checks/email"

const base = {
  to: "crew@example.com",
  firstName: "Alfredo",
  storeName: "Chris N Eddys - Van Nuys",
  pin: "1234",
  link: "https://dashboard.chrisneddys.com/checks/chris-n-eddys-van-nuys-abc123",
}

describe("pinEmailContent", () => {
  it("puts the link in the HTML, not only the plain text", () => {
    const { html, text, subject } = pinEmailContent(base)
    expect(subject).toBe("Your PIN and link for store checks · Van Nuys")
    expect(html).toContain(`href="${base.link}"`)
    expect(html).toContain("Open store checks")
    expect(html).toContain("Abrir revisiones")
    expect(text).toContain(base.link)
  })

  it("shows the PIN and the steps in English and Spanish", () => {
    const { html, text } = pinEmailContent(base)
    expect(html.match(/1234/g)?.length).toBe(2)
    expect(html).toContain("How it works")
    expect(html).toContain("En español")
    expect(text).toContain("5. Tap Submit at the bottom when you finish.")
    expect(text).toContain("5. Toca Submit al final cuando termines.")
  })

  it("leaves the buttons out when the store has no link yet", () => {
    const { html, text } = pinEmailContent({ ...base, link: "" })
    expect(html).not.toContain("href=")
    expect(html).toContain("Scan the QR poster in the store.")
    expect(text).not.toContain("Open store checks:")
  })

  it("escapes names", () => {
    const { html } = pinEmailContent({ ...base, firstName: "<b>x</b>" })
    expect(html).not.toContain("<b>x</b>")
  })
})

describe("store label", () => {
  it("drops the brand with any separator the check pages accept", () => {
    expect(pinEmailContent({ ...base, storeName: "Chris N Eddys · Glendale" }).subject).toMatch(/· Glendale$/)
    expect(pinEmailContent({ ...base, storeName: "Hollywood" }).subject).toMatch(/· Hollywood$/)
  })
})
