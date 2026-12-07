import { describe, expect, it } from "vitest"
import { readFileSync } from "node:fs"
import { COUNT_TEXT, sayDay, sayRefusal } from "@/components/count-flow/text"
import { REFUSALS, noUnitText, pinNotOnText, refusalOf, type Refusal } from "@/lib/inventory/count-refusals"

/**
 * The server refuses in English. The Spanish page must not show that: every
 * refusal it can receive has its own words in both languages, and the server
 * string is shown only for one nobody listed.
 */
const names = Object.keys(REFUSALS) as Refusal[]

describe("what the server refuses with", () => {
  it("has words in English and in Spanish for every refusal", () => {
    for (const lang of ["en", "es"] as const) {
      expect(Object.keys(COUNT_TEXT[lang].refusals).sort()).toEqual([...names].sort())
      for (const n of names) expect(COUNT_TEXT[lang].refusals[n].length, `${lang}.${n}`).toBeGreaterThan(8)
    }
  })

  it("says each one in Spanish on the Spanish page, never as the server sent it", () => {
    for (const n of names) {
      const sent = n === "noUnit" ? noUnitText("ground beef") : n === "pinNotOn" ? pinNotOnText("Van Nuys") : REFUSALS[n]
      expect(refusalOf(sent), n).toBe(n)
      expect(sayRefusal(COUNT_TEXT.es, sent), n).toBe(COUNT_TEXT.es.refusals[n])
      expect(sayRefusal(COUNT_TEXT.es, sent), n).not.toBe(sent)
    }
  })

  it("keeps the store's and the item's name in English, and shows a refusal nobody listed as it came", () => {
    expect(sayRefusal(COUNT_TEXT.en, pinNotOnText("Van Nuys"))).toBe("That PIN isn't switched on for inventory at Van Nuys. Ask your manager.")
    expect(sayRefusal(COUNT_TEXT.en, noUnitText("ground beef"))).toBe("ground beef has no recipe unit yet")
    expect(sayRefusal(COUNT_TEXT.es, "Something new")).toBe("Something new")
    expect(refusalOf("")).toBeNull()
  })

  it("is what the routes and the saves answer with: none writes its refusal in place", () => {
    const files = [
      ...["save", "finish", "change", "state", "pin"].map((r) => `src/app/api/checks/[code]/count/${r}/route.ts`),
      "src/lib/inventory/count-core.ts",
      "src/app/checks/[code]/inventory/crew-count-client.tsx",
    ]
    for (const f of files) {
      const src = readFileSync(f, "utf8")
      expect(src.match(/error: ["`][^"`]+["`]/g) ?? [], f).toEqual([])
      expect(src.match(/\?\? "[A-Z][^"]+"/g) ?? [], f).toEqual([])
    }
  })
})

describe("the day an inventory was sent", () => {
  it("is said in the page's language", () => {
    expect(sayDay(COUNT_TEXT.en, "2026-12-06", "Sun Dec 6")).toBe("Sun Dec 6")
    expect(sayDay(COUNT_TEXT.es, "2026-12-06", "Sun Dec 6")).toBe("domingo 6 de diciembre")
    expect(COUNT_TEXT.es.weekDoneBy("Levon", sayDay(COUNT_TEXT.es, "2026-12-06", "Sun Dec 6"))).toBe("Lo hizo Levon el domingo 6 de diciembre.")
  })

  it("falls back to the label it was sent when there is no date", () => {
    expect(sayDay(COUNT_TEXT.es, undefined, "Sun Dec 6")).toBe("Sun Dec 6")
    expect(sayDay(COUNT_TEXT.es, "nonsense", "Sun Dec 6")).toBe("Sun Dec 6")
  })
})
