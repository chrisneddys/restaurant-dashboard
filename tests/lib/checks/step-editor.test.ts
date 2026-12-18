import { describe, expect, it } from "vitest"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { crewHelp, MAX_HELP_CHARS, tickLinesFor, tickSteps } from "@/lib/checks/help"
import {
  addGroup,
  alignSpanish,
  applyPaste,
  emptyRow,
  endOfGroup,
  insertAfter,
  moveRow,
  parsePastedList,
  parseSteps,
  removeRow,
  serializeSteps,
  spanishLinesUp,
  stepCounts,
  tooLongMessage,
  updateRow,
  type StepRow,
} from "@/lib/checks/step-editor"

/** The live Glendale "Set up kitchen" text (tests/fixtures/checks), split into its two stored fields. */
function glendale(): { helpEn: string; helpEs: string } {
  const md = readFileSync(join(process.cwd(), "tests/fixtures/checks/glendale-set-up-kitchen.md"), "utf8")
  const part = (name: string) => {
    const from = md.indexOf(`## ${name}\n`) + `## ${name}\n`.length
    const next = md.indexOf("\n## ", from)
    return md.slice(from, next === -1 ? undefined : next).trim()
  }
  return { helpEn: part("helpEn"), helpEs: part("helpEs") }
}

const step = (en: string, es = ""): StepRow => ({ id: `t-${en}`, kind: "step", en, es })
const group = (en: string, es = ""): StepRow => ({ id: `g-${en}`, kind: "group", en, es })

describe("parseSteps / serializeSteps", () => {
  it("round-trips the live Glendale text exactly", () => {
    const g = glendale()
    expect(g.helpEn.split("\n")).toHaveLength(25)
    const parsed = parseSteps(g.helpEn, g.helpEs)
    expect(parsed.esRaw).toBeNull()
    expect(stepCounts(parsed.rows)).toEqual({ steps: 19, groups: 6, noSpanish: 0 })
    expect(serializeSteps(parsed.rows)).toEqual(g)
  })

  it("reads headings as groups without the #, and pairs Spanish by line", () => {
    const { rows } = parseSteps(glendale().helpEn, glendale().helpEs)
    expect(rows[0]).toMatchObject({ kind: "group", en: "Turn on as you walk in", es: "Prende al llegar" })
    expect(rows[3]).toMatchObject({ kind: "step", en: "Turn on the main grill to 375°", es: "Prende la plancha principal a 375°" })
  })

  it("what it writes reads back on the crew page as the same steps, in both languages", () => {
    const g = glendale()
    const out = serializeSteps(parseSteps(g.helpEn, g.helpEs).rows)
    const help = crewHelp({ ...out, helpTicks: true })!
    expect(help.ticks).toBe(true)
    expect(tickSteps(help.en)).toHaveLength(19)
    expect(tickLinesFor(help, "es")).toEqual(tickLinesFor(crewHelp({ ...g, helpTicks: true })!, "es"))
    expect(tickLinesFor(help, "es")[0]).toEqual({ head: "Prende al llegar", k: null })
  })

  it("drops blank lines and blank rows, and trims", () => {
    expect(parseSteps("  a \n\n b", "").rows.map((r) => r.en)).toEqual(["a", "b"])
    expect(serializeSteps([step("a"), step("  "), step(" b ")])).toEqual({ helpEn: "a\nb", helpEs: "" })
  })

  it("writes Spanish for every row or none: a missing one takes the English line, so crew alignment holds", () => {
    const out = serializeSteps([group("Grill", "Plancha"), step("Heat it"), step("Scrape it", "Ráspala")])
    expect(out).toEqual({ helpEn: "# Grill\nHeat it\nScrape it", helpEs: "# Plancha\nHeat it\nRáspala" })
    expect(spanishLinesUp(out.helpEn.split("\n"), out.helpEs.split("\n"))).toBe(true)
    // …and reads back as "no Spanish yet" on that row.
    expect(parseSteps(out.helpEn, out.helpEs).rows.map((r) => r.es)).toEqual(["Plancha", "", "Ráspala"])
  })

  it("a row with Spanish but no English is not written (it would slip every Spanish line after it)", () => {
    expect(serializeSteps([step("", "Hola"), step("A", "B")])).toEqual({ helpEn: "A", helpEs: "B" })
  })

  it("a step can't start with # (crew would read a heading)", () => {
    expect(serializeSteps([step("#5 burger")]).helpEn).toBe("5 burger")
  })

  it("keeps Spanish that doesn't line up, untouched, and flags it", () => {
    const parsed = parseSteps("# A\none\ntwo", "uno\ndos")
    expect(parsed.esRaw).toBe("uno\ndos")
    expect(parsed.rows.map((r) => r.es)).toEqual(["", "", ""])
    // Edits to the English keep the Spanish as it was.
    const edited = updateRow(parsed.rows, parsed.rows[1].id, { en: "one!" })
    expect(serializeSteps(edited, parsed.esRaw)).toEqual({ helpEn: "# A\none!\ntwo", helpEs: "uno\ndos" })
  })

  it("Spanish only (no English) is kept as mismatched rather than lost", () => {
    const parsed = parseSteps("", "uno")
    expect(parsed.rows).toEqual([])
    expect(parsed.esRaw).toBe("uno")
  })

  it("reuses ids by position so a reload does not remount rows", () => {
    const first = parseSteps("a\nb", "")
    const again = parseSteps("a\nB", "", first.rows)
    expect(again.rows.map((r) => r.id)).toEqual(first.rows.map((r) => r.id))
  })
})

describe("edits", () => {
  const rows = [group("G1"), step("a"), step("b"), group("G2"), step("c")]

  it("inserts after a row, at the start, or at the end", () => {
    const n = emptyRow()
    expect(insertAfter(rows, "t-a", n).map((r) => r.id)).toEqual(["g-G1", "t-a", n.id, "t-b", "g-G2", "t-c"])
    expect(insertAfter(rows, null, n)[0]).toBe(n)
    expect(insertAfter(rows, "nope", n).at(-1)).toBe(n)
  })

  it("removes, moves and renames", () => {
    expect(removeRow(rows, "t-b").map((r) => r.en)).toEqual(["G1", "a", "G2", "c"])
    // A step dragged past a heading lands in the next group.
    expect(moveRow(rows, 1, 3).map((r) => r.en)).toEqual(["G1", "b", "G2", "a", "c"])
    expect(moveRow(rows, 0, 9)).toBe(rows)
    expect(updateRow(rows, "g-G2", { en: "Fry" })[3]).toMatchObject({ kind: "group", en: "Fry" })
  })

  it("adds a group at the end with one empty step", () => {
    const out = addGroup(rows)
    expect(out.rows.slice(-2).map((r) => r.kind)).toEqual(["group", "step"])
    expect(out.rows.at(-2)!.id).toBe(out.id)
  })

  it("finds the end of a group", () => {
    expect(endOfGroup(rows, "g-G1")).toBe("t-b")
    expect(endOfGroup(rows, "g-G2")).toBe("t-c")
    expect(endOfGroup([step("x"), group("G")], null)).toBe("t-x")
    expect(endOfGroup(rows, null)).toBeNull()
  })

  it("lines Spanish up by order when the counts match, and refuses when they don't", () => {
    const r = [group("Grill"), step("Heat"), step("Scrape")]
    const fixed = alignSpanish(r, "Calienta\n# Plancha\nRaspa")!
    expect(fixed.map((x) => x.es)).toEqual(["Plancha", "Calienta", "Raspa"])
    expect(serializeSteps(fixed).helpEs).toBe("# Plancha\nCalienta\nRaspa")
    expect(alignSpanish(r, "uno")).toBeNull()
  })
})

describe("parsePastedList", () => {
  it("strips bullets, numbering, dashes and boxes, and drops blank lines", () => {
    const rows = parsePastedList("1. Turn on the lights\n2) Turn on the hood\n\n- Grill to 375°\n• Bread grill\n[ ] Sanitizer\n- [x] Buckets\n(3) Towels\n* Mop")
    expect(rows.map((r) => r.en)).toEqual(["Turn on the lights", "Turn on the hood", "Grill to 375°", "Bread grill", "Sanitizer", "Buckets", "Towels", "Mop"])
    expect(rows.every((r) => r.kind === "step")).toBe(true)
  })

  it("keeps numbers that are part of the step", () => {
    expect(parsePastedList("3 containers of cheese\n3–4 butter sticks\n1.5 lb onions").map((r) => r.en)).toEqual([
      "3 containers of cheese",
      "3–4 butter sticks",
      "1.5 lb onions",
    ])
  })

  it("reads a line ending with ':' or starting with '#' as a group", () => {
    const rows = parsePastedList("Main grill:\nTwo trays of meat\n# Bread grill\nMain grill tools: salt, spatulas")
    expect(rows.map((r) => [r.kind, r.en])).toEqual([
      ["group", "Main grill"],
      ["step", "Two trays of meat"],
      ["group", "Bread grill"],
      ["step", "Main grill tools: salt, spatulas"],
    ])
  })

  it("splits a tab into English and Spanish", () => {
    expect(parsePastedList("Wipe tables\tLimpia las mesas")[0]).toMatchObject({ en: "Wipe tables", es: "Limpia las mesas" })
  })

  it("Replace swaps every row; Add goes after them, past a blank last step", () => {
    const now = [step("a"), emptyRow()]
    const pasted = parsePastedList("x\ny")
    expect(applyPaste(now, pasted, "replace")).toBe(pasted)
    expect(applyPaste(now, pasted, "add").map((r) => r.en)).toEqual(["a", "x", "y"])
  })

  it("the Glendale list pasted as plain text reads back as the same steps and groups", () => {
    const g = glendale()
    const rows = parsePastedList(g.helpEn)
    expect(serializeSteps(rows).helpEn).toBe(g.helpEn)
  })
})

describe("tooLongMessage", () => {
  it("is null under the limit and names the language over it", () => {
    expect(tooLongMessage({ helpEn: "a", helpEs: "" })).toBeNull()
    const long = "x".repeat(MAX_HELP_CHARS + 1)
    expect(tooLongMessage({ helpEn: long, helpEs: "" })).toMatch(/English steps are too long/)
    expect(tooLongMessage({ helpEn: "", helpEs: long })).toMatch(/Spanish steps/)
  })
})
