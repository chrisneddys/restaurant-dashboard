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

describe("sendPinEmails", () => {
  it("sends everyone in one batch call, 100 at a time", async () => {
    const { sendPinEmails } = await import("@/lib/checks/email")
    process.env.RESEND_API_KEY = "k"
    process.env.CHECKS_EMAIL_FROM = "Checks <checks@example.com>"
    const calls: unknown[][] = []
    const orig = globalThis.fetch
    globalThis.fetch = (async (url: string, init: RequestInit) => {
      calls.push([url, JSON.parse(String(init.body))])
      return new Response("{}", { status: 200 })
    }) as typeof fetch
    try {
      const list = Array.from({ length: 101 }, (_, i) => ({ ...base, to: `c${i}@example.com` }))
      expect(await sendPinEmails(list)).toEqual({ ok: true })
      expect(calls).toHaveLength(2)
      expect(calls[0][0]).toBe("https://api.resend.com/emails/batch")
      expect((calls[0][1] as unknown[]).length).toBe(100)
      expect((calls[1][1] as { to: string[] }[])[0].to).toEqual(["c100@example.com"])
    } finally {
      globalThis.fetch = orig
      delete process.env.RESEND_API_KEY
      delete process.env.CHECKS_EMAIL_FROM
    }
  })
})
