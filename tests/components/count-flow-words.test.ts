import { describe, expect, it } from "vitest"
import { COUNT_TEXT } from "@/components/count-flow/text"
import { everyWordEs } from "@/lib/checks/count-words"
import { countLink, countTextBody } from "@/lib/checks/text"
import { CHANGE_CLOSED, CHANGE_NOT_SENT, CHANGE_SETUP } from "@/lib/inventory/count-changes"
import { COUNT_CLOSED, COUNT_MOVED, OWNER_SIGNED_OUT } from "@/lib/inventory/count-closed"
import { WEEK_DONE } from "@/lib/inventory/count-week-text"

/**
 * The owner's rule (2026-12-06): the word "count" is in nothing a person
 * reads. It is "inventory", and the verb goes too ("Not done", "Enter what
 * is on the shelf"). This reads every string the screens, the text message
 * and the refusals can say, in both languages, so a new key cannot bring the
 * word back.
 */

/** "count", "counted", "counting", "recount"; never "account" or "discount". */
const ENGLISH = /(?<![a-z])(?:re|un|mis)?count(?:s|ed|ing|er|ers)?(?![a-z])/i
/** conteo, contar, contado/contados, contando, contaste, conté, contó, cuenta; never "encontré". */
const SPANISH = /(?<![a-záéíóúñü])(?:re)?(?:conteo|contar|contad|contando|contaste|contamos|conté|contó|cuenta|cuente)/i

/** A string that may say it anyway, word for word, with the reason beside it. None today. */
const ALLOWED: ReadonlyArray<string> = []

function saysCount(s: string): boolean {
  return !ALLOWED.includes(s) && (ENGLISH.test(s) || SPANISH.test(s))
}

/** Every string under a value: a function is called with a name and with 1 and several. */
function strings(v: unknown, path: string, out: Array<[string, string]>): Array<[string, string]> {
  if (typeof v === "string") out.push([path, v])
  else if (typeof v === "function") {
    for (const n of [0, 1, 2, 7]) {
      const args = Array.from({ length: Math.max(v.length, 3) }, (_, i) => (i === 0 ? ([n, "Ana"] as const) : ([n + i, "Sunday"] as const)))
      // Number-taking and string-taking entries are told apart by trying both.
      for (const pick of [0, 1] as const) {
        try {
          strings((v as (...a: unknown[]) => unknown)(...args.map((a) => a[pick])), `${path}()`, out)
        } catch {
          // A string where a number belongs: the other call covers this entry.
        }
      }
    }
  } else if (v && typeof v === "object") {
    for (const [k, inner] of Object.entries(v)) strings(inner, `${path}.${k}`, out)
  }
  return out
}

describe("the word rule itself", () => {
  it("catches the word in every form, and leaves the words that only contain it", () => {
    for (const s of ["Start the count", "3 of 4 counted", "Keep counting", "Counts are in", "Recount it", "Conteo enviado", "Sin contar", "2 contados", "Contaste:", "Conté mal", "Cuenta lo que hay"]) {
      expect(saysCount(s), s).toBe(true)
    }
    for (const s of ["That inventory isn't on your account", "No discount", "Encontré más", "Encontraste más", "Inventario enviado", "County line"]) {
      expect(saysCount(s), s).toBe(false)
    }
  })
})

describe("nothing a person reads says count", () => {
  it("in the screens' words, English and Spanish", () => {
    const all = strings(COUNT_TEXT, "COUNT_TEXT", [])
    expect(all.length).toBeGreaterThan(200)
    expect(all.filter(([, s]) => saysCount(s))).toEqual([])
  })

  it("in the Spanish names for items and boxes", () => {
    const all = everyWordEs()
    expect(all.length).toBeGreaterThan(50)
    expect(all.filter(saysCount)).toEqual([])
  })

  it("in the text message, the link, and what a save, a send or a change is refused with", () => {
    const checks = "https://example.test/checks/abc/"
    const said = [
      countLink(checks),
      countTextBody({ firstName: "Ana", storeName: "Hollywood", pin: "1234", link: checks }),
      COUNT_CLOSED, COUNT_MOVED, OWNER_SIGNED_OUT, WEEK_DONE, CHANGE_CLOSED, CHANGE_NOT_SENT, CHANGE_SETUP,
    ]
    expect(said.filter(saysCount)).toEqual([])
  })
})
