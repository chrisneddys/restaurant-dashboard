/**
 * The weekly price email: which prices make it, the one-page cut, the words,
 * and the look-up's refusal of anything it cannot point at.
 */
import { describe, expect, it, vi } from "vitest"

// The look-up module records its AI usage through Prisma; nothing here calls it.
vi.mock("@/lib/prisma", () => ({ prisma: {} }))

import type { ShownMove } from "@/lib/counter/shown-unit"
import {
  DROP_LINES, FULL_CARDS, SHORT_LINES, headlineWords, netWords, onePage, pickPriceWatch, priceWatchEmail,
  priceWatchRecipients, subjectFor, whatToSay,
} from "@/lib/price-watch/email"
import { citedUrls, parseResearch } from "@/lib/price-watch/research"

function move(id: string, baseline: number, latest: number, volume30: number, extra: Partial<ShownMove> = {}): ShownMove {
  return {
    id, name: `Item ${id}`, recipeUnit: "lb", recipes: 1, latest, latestAt: new Date("2026-12-14"), setAside: [], baseline,
    move: (latest - baseline) / baseline, volume30, impact30: (latest - baseline) * volume30, held: false, boughtText: `${volume30.toLocaleString("en-US")} lb`, readings: [], packVaries: false,
    ...extra,
  }
}

describe("pickPriceWatch", () => {
  it("keeps a move of 3% worth $20 a month, biggest dollars first, and drops the rest", () => {
    const w = pickPriceWatch([
      move("small-pct", 10, 10.2, 1000), // +2%: under the percent
      move("small-money", 1, 1.5, 10), // +50% but $5 a month
      move("b", 10, 10.5, 100), // +5%, $50
      move("a", 3, 3.3, 1000), // +10%, $300
      move("held", 1, 30, 100, { held: true }),
      move("down", 5, 4, 100), // −20%, −$100
      move("nan", 0, 1, 10, { move: Infinity }),
    ])
    expect(w.up.map((m) => m.id)).toEqual(["a", "b"])
    expect(w.down.map((m) => m.id)).toEqual(["down"])
  })
})

describe("one page", () => {
  const many = pickPriceWatch([
    ...Array.from({ length: 20 }, (_, i) => move(`u${i}`, 10, 11, 100 + i)),
    ...Array.from({ length: 9 }, (_, i) => move(`d${i}`, 10, 9, 100 + i)),
  ])

  it("cuts twenty increases and nine decreases to the same few rows", () => {
    const page = onePage(many)
    expect(page.cards).toHaveLength(FULL_CARDS)
    expect(page.lines).toHaveLength(SHORT_LINES)
    expect(page.moreUp).toBe(20 - FULL_CARDS - SHORT_LINES)
    expect(page.drops).toHaveLength(DROP_LINES)
    expect(page.moreDown).toBe(9 - DROP_LINES)
    expect(page.cards[0].id).toBe("u19")
  })

  it("is no longer with twenty increases than with eight", () => {
    const eight = { up: many.up.slice(0, FULL_CARDS + SHORT_LINES), down: many.down.slice(0, DROP_LINES) }
    const rows = (html: string) => html.split("<tr").length
    const big = priceWatchEmail({ watch: many, dateLabel: "Mon, Dec 21", baseUrl: "https://d.example" })
    const small = priceWatchEmail({ watch: eight, dateLabel: "Mon, Dec 21", baseUrl: "https://d.example" })
    expect(rows(big.html)).toBe(rows(small.html))
    expect(big.html).toContain("and 13 more went up")
    expect(big.html).toContain("and 6 more came down")
    expect(big.text).toContain("and 13 more went up")
  })
})

describe("the words", () => {
  it("prints a price, a percent and a name as the Prices page does", () => {
    const e = priceWatchEmail({
      watch: { up: [move("a", 0.3456, 0.358, 100_000, { name: "lamb potato fry ss 1/4 stealth", recipeUnit: "bag" })], down: [move("d", 5, 3.9, 100)] },
      dateLabel: "Mon, Dec 21",
      baseUrl: "",
    })
    expect(e.text).toContain("FRIES ▲ 4%")
    expect(e.text).toContain("$0.35 to $0.36 a bag · about $1,240 more a month")
    expect(e.text).toContain("- Item d: ▼ 22%, $110 less a month")
  })

  it("says the headline, the net and the subject", () => {
    const w = pickPriceWatch([move("a", 3, 3.3, 1000), move("d1", 5, 4, 100), move("d2", 5, 4, 200)])
    expect(headlineWords(w)).toBe("One price went up. Two came down.")
    expect(netWords(w)).toContain("Together, it comes out even.")
    expect(subjectFor(w)).toBe("Price watch: 1 price went up, $300 more a month")
    const none = pickPriceWatch([])
    expect(headlineWords(none)).toBe("No price moved much this week.")
    expect(subjectFor(none)).toBe("Price watch: no price went up much this week")
    expect(netWords(pickPriceWatch([move("d1", 5, 4, 100)]))).toContain("about $100 less a month")
  })

  it("writes what to say from the item's own figures", () => {
    const m = { ...move("a", 3, 3.3, 1000), source: { vendor: "Sysco", product: "ROLL POTATO 3.5" } }
    expect(whatToSay(m)).toBe(
      `"We bought 1,000 lb of Item a in the last 30 days. The price went from $3.00 to $3.30 a lb, about $300 more a month. Can you hold us at $3.00?"`,
    )
  })

  it("puts the AI logo top right, escapes names, and shows a listing only with its link", () => {
    const up = { ...move("a", 3, 3.3, 1000, { name: "Rolls <b>" }), source: { vendor: "Sysco", product: "ROLL" }, research: { seller: "Shop", price: "$34.41 for a case of 72", url: "https://shop.example/p/1" } }
    const e = priceWatchEmail({ watch: { up: [up, move("b", 10, 10.5, 100)], down: [] }, dateLabel: "Mon, Dec 21", baseUrl: "https://d.example/" })
    expect(e.html).toContain(`src="https://d.example/logo-ai.png"`)
    expect(e.html.indexOf("Price watch")).toBeLessThan(e.html.indexOf("logo-ai.png"))
    expect(e.html).not.toContain("Rolls <b>")
    expect(e.html).toContain("Sysco · ROLL")
    expect(e.html).toContain(`href="https://shop.example/p/1"`)
    expect(e.html.match(/Listed elsewhere/g)).toHaveLength(2) // the card's box and the footer's explanation
    expect(e.text).toContain("Listed elsewhere: Shop lists it at $34.41 for a case of 72. https://shop.example/p/1")
    expect(e.html).toContain("https://d.example/dashboard/invoices/prices")
  })

  it("reads who it goes to", () => {
    expect(priceWatchRecipients(undefined)).toEqual(["chris@chrisneddys.com"])
    expect(priceWatchRecipients("a@b.co; c@d.co, nope")).toEqual(["a@b.co", "c@d.co"])
  })
})

describe("the look-up", () => {
  const response = {
    output: [
      { type: "web_search_call", action: { type: "open_page", url: "https://www.shop.example/p/1?ref=x" } },
      { type: "web_search_call", action: { type: "search", sources: [{ url: "https://other.example/a" }] } },
      { type: "message", content: [{ type: "output_text", annotations: [{ type: "url_citation", url: "https://cited.example/z/" }] }] },
    ],
  }
  const cited = citedUrls(response)

  it("collects every page the search opened or cited", () => {
    expect([...cited]).toEqual(["https://www.shop.example/p/1?ref=x", "https://other.example/a", "https://cited.example/z/"])
    expect(citedUrls(null).size).toBe(0)
  })

  it("keeps a listing whose page was cited, however the address is spelled", () => {
    const ok = JSON.stringify({ found: true, seller: "Shop", price: "$34.41 for a case of 72", url: "https://shop.example/p/1" })
    expect(parseResearch(ok, cited)).toEqual({ seller: "Shop", price: "$34.41 for a case of 72", url: "https://shop.example/p/1" })
  })

  it("refuses a page the search never opened, no price, not found, and junk", () => {
    const base = { found: true, seller: "Shop", price: "$34.41", url: "https://shop.example/p/1" }
    expect(parseResearch(JSON.stringify({ ...base, url: "https://made-up.example/p" }), cited)).toBeNull()
    expect(parseResearch(JSON.stringify({ ...base, price: "call for price" }), cited)).toBeNull()
    expect(parseResearch(JSON.stringify({ ...base, found: false }), cited)).toBeNull()
    expect(parseResearch(JSON.stringify({ ...base, url: "javascript:alert(1)" }), cited)).toBeNull()
    expect(parseResearch("not json", cited)).toBeNull()
  })
})
