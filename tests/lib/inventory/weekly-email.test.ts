import { readFileSync, writeFileSync } from "node:fs"
import path from "node:path"
import { describe, expect, it } from "vitest"
import {
  alreadySent, DEFAULT_INVENTORY_EMAIL_TO, emailWeek, endDayWords, GOOD_TOKEN, headline, inSendWindow, inventoryEmailRecipients,
  isEmailAddress, itemSentence, sendWindow, STORE_ACCENT_TOKENS, storeCards, weeklyInventoryEmail,
} from "@/lib/inventory/weekly-email"
import { BEFORE, MONDAY_9AM, row, sampleBoard, WEEK } from "./fixtures/weekly-email-board"
import type { PlainFigures } from "@/lib/counter/inventory-plain"

const BASE = "https://dash.example.test"
const build = (over: Partial<Parameters<typeof weeklyInventoryEmail>[0]> = {}) =>
  weeklyInventoryEmail({ board: sampleBoard(), week: WEEK, before: BEFORE, baseUrl: BASE, ...over })

/** Same rule as tests/components/count-flow-words.test.ts: "count" in any form, never "account". */
const SAYS_COUNT = /(?<![a-z])(?:re|un|mis)?count(?:s|ed|ing|er|ers)?(?![a-z])/i

/** What a person reads in the HTML: tags, attributes and URLs out. */
const readable = (html: string) => html.replace(/<[^>]*>/g, " ").replace(/&nbsp;/g, " ")

describe("the weekly inventory email", () => {
  it("is about the week that just ended", () => {
    const e = build()
    expect(e.subject).toBe("Inventory for the week ending Sun Dec 13")
    expect(e.text).toContain("Week of Dec 7 to Dec 13")
  })

  it("leads with the missing dollars across the stores and the change from the week before", () => {
    const e = build()
    // Hollywood $100.40 + $228.60, Glendale $200; Van Nuys has not done it.
    expect(e.html).toContain("About $529 of food is missing across 2 of your 3 stores")
    expect(e.html).toContain("▲ $243 more than the week before")
    expect(e.text).toContain("▲ $243 more than the week before")
  })

  it("says less when it went down, and leaves the comparison out when the week before is unknown", () => {
    const less = build({ before: new Map([["s-holly", { missing: 0, over: 0, ok: 0, cant: 0, missingALotDollars: null, allMissingDollars: 600 }], ["s-glen", { missing: 0, over: 0, ok: 0, cant: 0, missingALotDollars: null, allMissingDollars: 0 }]]) })
    expect(less.html).toContain("▼ $71 less than the week before")
    const unknown = build({ before: new Map([["s-holly", BEFORE.get("s-holly")!]]) })
    expect(unknown.html).toContain("About $529 of food is missing")
    expect(unknown.html).not.toMatch(/than the week before/)
    expect(unknown.text).not.toMatch(/than the week before/)
  })

  it("says 'across your 3 stores' when every store is in, and names the store when only one is", () => {
    const board = sampleBoard()
    board.stores[2] = { ...board.stores[1], store: { ...board.stores[2].store }, last: { ...board.stores[1].last!, storeId: "s-van" } }
    expect(headline(storeCards(board, WEEK, new Map())).big).toBe("About $729 of food is missing across your 3 stores")
    const one = sampleBoard()
    one.stores = one.stores.slice(1)
    expect(headline(storeCards(one, WEEK, BEFORE))).toEqual({ big: "About $200 of food is missing at Glendale", change: { words: "▲ $100 more than the week before", dir: "up" } })
  })

  it("has one card per store with who did it, the three numbers and a button to the store", () => {
    const e = build()
    expect(e.html).toContain("Finished Sun 9:40 pm by Maria")
    expect(e.html).toContain("Finished Sun 8:02 pm by José")
    expect(e.html).toContain(`href="${BASE}/dashboard/count?store=s-holly"`)
    expect(e.html).toContain("Open Hollywood")
    expect(e.html).toContain("Open Van Nuys")
    expect(e.text).toContain("1 add up · 2 missing a lot · 1 over-ordered")
    // Store colours: Counter's --ct-store-1…3 (light) in hex, as the card's top border.
    expect(e.html).toContain("border-top:6px solid #027c7c")
    expect(e.html).toContain("border-top:6px solid #a82418")
    expect(e.html).toContain("border-top:6px solid #442878")
  })

  it("says plainly when a store has not done last week's inventory", () => {
    const e = build()
    expect(e.html).toContain("Van Nuys has not done last week&#39;s inventory yet.")
    expect(e.text).toContain("Van Nuys has not done last week's inventory yet.")
    // Its older week's figures are not shown as last week's.
    expect(e.text.split("VAN NUYS")[1]).not.toContain("missing a lot")
  })

  it("lists only Missing a lot and Over-ordered items, worst first, with a plain sentence in the item's unit", () => {
    const e = build()
    expect(e.text).toContain("- Potato buns (Missing a lot): 239 buns missing out of 2,130. About $100.")
    expect(e.text).toContain("- Ground beef (Missing a lot): 60 lb missing out of 400. About $229.")
    expect(e.text).toContain("- Oat milk (Over-ordered): 19 cartons left on the shelf, only 16 sold all week.")
    expect(e.text).not.toContain("Lettuce")
    expect(e.text).not.toContain("Pickles")
    const holly = e.text.split("HOLLYWOOD")[1]
    expect(holly.indexOf("Potato buns")).toBeLessThan(holly.indexOf("Oat milk"))
  })

  it("draws each item's bar as three table cells: sold, left, missing", () => {
    const e = build()
    expect(e.html).toContain('aria-label="sold 1700, left 191, missing 239"')
    expect(e.html).toMatch(/<td width="80%" style="background:#3f4652[^"]*">&nbsp;<\/td><td width="9%" style="background:#a3abb8[^"]*">&nbsp;<\/td><td width="11%" style="background:#d2452f/)
  })

  it("stops at six items a store and says how many more", () => {
    const board = sampleBoard()
    const missing = (i: number): PlainFigures => ({ ...board.stores[0].week!.rows[0].figs, dollars: 100 - i })
    const rows = Array.from({ length: 9 }, (_, i) => row(`x${i}`, `Item ${i}`, { noun: "bags", one: "bag", per: 1, whole: true }, missing(i)))
    board.stores[0].week = { ...board.stores[0].week!, rows }
    const e = weeklyInventoryEmail({ board, week: WEEK, before: BEFORE, baseUrl: BASE })
    expect(e.text).toContain("- Item 5 (Missing a lot)")
    expect(e.text).not.toContain("Item 6")
    expect(e.text).toContain("+ 3 more")
    expect(e.html).toContain("+ 3 more")
  })

  it("shows the logo from the dashboard's own address, with its size and alt text", () => {
    const e = build({ baseUrl: `${BASE}/` })
    expect(e.html).toMatch(new RegExp(`<img src="${BASE}/logo.png" width="170" height="96" alt="Chris N Eddy&#39;s"`))
    expect(e.html.match(/<img /g)).toHaveLength(1)
  })

  it("leaves the logo and buttons out without an address, rather than linking nowhere", () => {
    const e = build({ baseUrl: "" })
    expect(e.html).not.toContain("<img")
    expect(e.html).not.toContain("href=")
    expect(e.html).toContain("Chris N Eddy&#39;s")
  })

  it("is email-safe: tables, inline styles, 600px, system fonts, no style sheet, no web fonts", () => {
    const e = build()
    expect(e.html).toContain("max-width:600px")
    expect(e.html).not.toMatch(/<style|<link|@import|@font-face|class=|var\(--|oklch\(/)
    expect(e.html).toMatch(/font-family:-apple-system/)
    expect(e.html).toContain("Missing means bought, not sold and not on the shelf. It is an estimate of waste.")
    expect(e.text).toContain("Missing means bought, not sold and not on the shelf. It is an estimate of waste.")
  })

  it("escapes every name it is given", () => {
    const board = sampleBoard()
    board.stores[0].store.name = `<script>alert("x")</script>`
    board.stores[0].week!.rows[0].name = `Buns & <b>rolls</b>`
    board.stores[0].last!.by = `<img src=x>`
    const e = weeklyInventoryEmail({ board, week: WEEK, before: BEFORE, baseUrl: BASE })
    expect(e.html).not.toContain("<script>")
    expect(e.html).not.toContain("<b>rolls</b>")
    expect(e.html).not.toContain("<img src=x>")
    expect(e.html).toContain("&#60;script&#62;")
    expect(e.html).toContain("Buns &#38; &#60;b&#62;rolls&#60;/b&#62;")
  })

  it("never says count", () => {
    const e = build()
    expect(readable(e.html)).not.toMatch(SAYS_COUNT)
    expect(e.text.replace(/https?:\/\/\S+/g, "")).not.toMatch(SAYS_COUNT)
    expect(e.subject).not.toMatch(SAYS_COUNT)
    const board = sampleBoard()
    board.stores[1].last = { ...board.stores[1].last!, at: "2026-12-15T18:00:00.000Z" }
    board.stores[0].week = null
    const odd = weeklyInventoryEmail({ board, week: WEEK, before: BEFORE, baseUrl: BASE })
    expect(readable(odd.html)).not.toMatch(SAYS_COUNT)
  })

  // INVENTORY_EMAIL_SAMPLE=/tmp/inventory-email-sample.html npx vitest run tests/lib/inventory/weekly-email.test.ts
  it.runIf(Boolean(process.env.INVENTORY_EMAIL_SAMPLE))("writes the sample out for a look", () => {
    writeFileSync(process.env.INVENTORY_EMAIL_SAMPLE!, build().html)
  })
})

describe("storeCards", () => {
  it("uses a store's latest week only when it closes in the week the email is about", () => {
    const board = sampleBoard()
    board.stores[1].last = { ...board.stores[1].last!, at: "2026-12-15T18:00:00.000Z" } // done Tuesday for this week
    board.stores[0].week = null // first inventory ever
    const [holly, glen, van] = storeCards(board, WEEK, BEFORE)
    expect(holly).toMatchObject({ kind: "none" })
    expect(glen).toMatchObject({ kind: "none" })
    expect(van).toMatchObject({ kind: "none", words: "Van Nuys has not done last week's inventory yet." })
    expect(headline([holly, glen, van]).big).toBe("No store has figures for last week yet")
  })

  it("leaves dollars unsaid when none is priced", () => {
    const board = sampleBoard()
    for (const s of board.stores) if (s.week) s.week = { ...s.week, tally: { ...s.week.tally, missingALotDollars: null, allMissingDollars: null } }
    const top = headline(storeCards(board, WEEK, BEFORE))
    expect(top).toEqual({ big: "No food with a price on file is missing across 2 of your 3 stores", change: null })
  })
})

describe("when an inventory was done", () => {
  it("the card says when it was really done, not the filing stamp", () => {
    const board = sampleBoard()
    // Filed to the week ending Sun Dec 13 (3:59 am Mon), really done Mon Dec 14 10:13 am LA.
    board.stores[0].last = { ...board.stores[0].last!, at: "2026-12-14T11:59:00.000Z", doneAt: "2026-12-14T18:13:00.000Z", late: true }
    const [holly] = storeCards(board, WEEK, BEFORE)
    expect(holly).toMatchObject({ kind: "week", who: "Finished Mon 10:13 am by Maria · finished late, filed to this week" })
  })
})

describe("itemSentence", () => {
  const f = (o: Partial<PlainFigures>): PlainFigures => ({ tag: "missing", reason: null, start: 0, bought: 0, had: 10, sold: 5, left: 4, missing: 1, logged: 0, extra: null, dollars: null, rough: false, movedIn: 0, movedOut: 0, ...o })
  it("says one of a thing in the singular and leaves an unpriced cost out", () => {
    expect(itemSentence({ figs: f({}), unit: { noun: "bottles", one: "bottle", per: 1, whole: true } })).toBe("1 bottle missing out of 10.")
  })
  it("says nothing when a figure or the unit is unknown", () => {
    expect(itemSentence({ figs: f({ had: null }), unit: { noun: "bottles", one: "bottle", per: 1, whole: true } })).toBeNull()
    expect(itemSentence({ figs: f({}), unit: null })).toBeNull()
  })
})

describe("when it goes out", () => {
  it("is about the week that ended at the last Monday 4:00 am turnover", () => {
    expect(emailWeek(MONDAY_9AM).startDay).toBe("2026-12-07")
    expect(emailWeek(new Date("2026-12-14T11:59:00Z")).startDay).toBe("2026-11-30") // Mon 3:59 am: the week has not ended yet
    expect(endDayWords("2026-12-13")).toBe("Sun Dec 13")
  })

  it("opens Monday 8:00 am and closes Wednesday 4:00 am in Los Angeles, in winter and summer", () => {
    expect(sendWindow(WEEK)).toEqual({ opens: new Date("2026-12-14T16:00:00Z"), closes: new Date("2026-12-16T12:00:00Z") })
    expect(inSendWindow(new Date("2026-12-14T15:59:00Z"))).toBe(false) // Mon 7:59 am
    expect(inSendWindow(new Date("2026-12-14T16:00:00Z"))).toBe(true) // Mon 8:00 am
    expect(inSendWindow(new Date("2026-12-16T11:59:00Z"))).toBe(true) // Wed 3:59 am
    expect(inSendWindow(new Date("2026-12-16T12:00:00Z"))).toBe(false) // Wed 4:00 am
    expect(inSendWindow(new Date("2026-12-18T20:00:00Z"))).toBe(false) // Friday
    // July (PDT, UTC-7): Monday 13 July 8:00 am is 15:00 UTC.
    expect(inSendWindow(new Date("2026-07-13T14:59:00Z"))).toBe(false)
    expect(inSendWindow(new Date("2026-07-13T15:00:00Z"))).toBe(true)
  })
})

describe("alreadySent", () => {
  const now = MONDAY_9AM
  const run = (status: string, metadata: unknown, minsAgo = 30) => ({ status, startedAt: new Date(now.getTime() - minsAgo * 60_000), metadata })
  it("is true after a SUCCESS for the same account and week", () => {
    expect(alreadySent([run("SUCCESS", { accountId: "a1", week: "2026-12-07", forced: false })], "a1", "2026-12-07", now)).toBe(true)
  })
  it("ignores other accounts, other weeks, failures and forced sends", () => {
    const runs = [
      run("SUCCESS", { accountId: "a2", week: "2026-12-07" }),
      run("SUCCESS", { accountId: "a1", week: "2026-11-30" }),
      run("FAILURE", { accountId: "a1", week: "2026-12-07" }),
      run("SUCCESS", { accountId: "a1", week: "2026-12-07", forced: true }),
      run("SUCCESS", null),
    ]
    expect(alreadySent(runs, "a1", "2026-12-07", now)).toBe(false)
  })
  it("counts a run still in progress, but not one stuck for longer than ten minutes", () => {
    expect(alreadySent([run("RUNNING", { accountId: "a1", week: "2026-12-07" }, 2)], "a1", "2026-12-07", now)).toBe(true)
    expect(alreadySent([run("RUNNING", { accountId: "a1", week: "2026-12-07" }, 30)], "a1", "2026-12-07", now)).toBe(false)
  })
})

describe("recipients", () => {
  it("reads INVENTORY_EMAIL_TO, comma separated, trimmed and without repeats", () => {
    expect(inventoryEmailRecipients(" a@x.com, b@y.org ,a@x.com,, not-an-email ")).toEqual(["a@x.com", "b@y.org"])
  })
  it("falls back to the owner's list when it is unset or names nobody", () => {
    expect(inventoryEmailRecipients(undefined)).toEqual(["chris@chrisneddys.com"])
    expect(inventoryEmailRecipients("  ")).toEqual([...DEFAULT_INVENTORY_EMAIL_TO])
  })
  it("knows one address from anything else", () => {
    expect(isEmailAddress("owner@example.com")).toBe(true)
    expect(isEmailAddress("a@x.com,b@y.com")).toBe(false)
    expect(isEmailAddress(null)).toBe(false)
  })
})

describe("colours", () => {
  it("are Counter's store and good colours (light theme)", () => {
    const css = readFileSync(path.resolve(__dirname, "../../../src/styles/counter.css"), "utf8")
    STORE_ACCENT_TOKENS.forEach((v, i) => {
      expect(css).toMatch(new RegExp(`--ct-store-${i + 1}:\\s*light-dark\\(${v.replace(/[()%.]/g, "\\$&")},`))
    })
    expect(css).toMatch(new RegExp(`--ct-good:\\s*light-dark\\(${GOOD_TOKEN.replace(/[()%.]/g, "\\$&")},`))
  })
})

describe("moved between stores this week", () => {
  const HW = { id: "s-holly", name: "Hollywood", accent: "var(--ct-store-1)" }
  const GL = { id: "s-glen", name: "Glendale", accent: "var(--ct-store-2)" }
  // Tue Dec 8, 2 pm in Los Angeles.
  const move = { id: "t1", store: GL, qty: 360, words: "5 cases", saidAt: "2026-12-08T22:00:00.000Z", by: "Chris", source: "button" }
  const withMove = () => {
    const board = sampleBoard()
    // The fixture's rows are shared between boards: the move goes on copies.
    const [h, g] = [board.stores[0].week!, board.stores[1].week!]
    board.stores[0].week = { ...h, rows: h.rows.map((r, i) => (i === 0 ? { ...r, moves: [{ ...move, dir: "out" as const }] } : r)) }
    board.stores[1].week = { ...g, rows: g.rows.map((r, i) => (i === 0 ? { ...r, moves: [{ ...move, store: HW, dir: "in" as const }] } : r)) }
    return board
  }
  const hint = {
    key: "s-glen|s-holly|i-ok|2026-12-07", ingredientId: "i-ok", name: "House sauce", rawName: "house sauce", hasPhoto: false,
    from: GL, to: HW, missing: 3, extra: 3, unit: { noun: "bags", one: "bag", per: 1, whole: false },
    suggest: { countItemId: "ci", values: [3], words: "3 bags", qty: 3 }, at: "2026-12-10T12:00:00.000Z", weekId: "c-glen-2", weekKey: "2026-12-07",
  }

  it("lists each move once, though it is in both stores' weeks", () => {
    const board = withMove()
    const e = build({ board })
    // The item's name as the board has it (other tests here rename the shared rows).
    const name = board.stores[0].week!.rows[0].name
    expect(e.text).toContain("MOVED BETWEEN STORES THIS WEEK")
    expect(e.text.split(`- ${name}: 5 cases, Hollywood to Glendale (Tue, Chris)`)).toHaveLength(2)
    expect(readable(e.html)).toContain("Moved between stores this week")
    expect(readable(e.html)).toContain("5 cases, Hollywood to Glendale (Tue, Chris)")
  })

  it("asks the questions not answered yet, with a link to the store to answer in the app", () => {
    const e = build({ hints: [hint] })
    expect(e.text).toContain(`Did this move? House sauce: Glendale is missing 3 bags, Hollywood has 3 extra. Answer in the app: ${BASE}/dashboard/count?store=s-glen&tab=moves`)
    expect(e.html).toContain(`href="${BASE}/dashboard/count?store=s-glen&#38;tab=moves"`)
    expect(readable(e.html)).toContain("Answer in the app")
  })

  it("leaves a question out when one of its stores has no week in the email", () => {
    const e = build({ hints: [{ ...hint, to: { id: "s-van", name: "Van Nuys", accent: "var(--ct-store-3)" } }] })
    expect(e.text).not.toContain("Did this move?")
  })

  it("has no block at all in a week with no move and no question", () => {
    const e = build()
    expect(e.text).not.toContain("MOVED BETWEEN STORES")
    expect(e.html).not.toContain("Moved between stores")
  })

  it("never says count, with the block in", () => {
    const e = build({ board: withMove(), hints: [hint] })
    expect(readable(e.html)).not.toMatch(SAYS_COUNT)
    expect(e.text.replace(/https?:\/\/\S+/g, "")).not.toMatch(SAYS_COUNT)
  })
})
