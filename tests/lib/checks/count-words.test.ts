import { describe, expect, it } from "vitest"
import { readFileSync } from "node:fs"
import { countNameEs, findKey, nameMatch, nameMatches, unitEs } from "@/lib/checks/count-words"
import { countName } from "@/lib/checks/count-view"
import { COUNT_TEXT } from "@/components/count-flow/text"
import { holdsOf, nameOf, unitOf } from "@/components/count-flow/numbers"
import { CREW_TEXT, sayValues } from "@/app/checks/[code]/inventory/words"
import type { CrewCountItem } from "@/lib/checks/count-view"

/**
 * The count in Spanish. A name with no Spanish yet must fall back to the
 * English the owner wrote, never to nothing.
 */

const item = (name: string, labels: string[], holds: Array<string | null> = []): CrewCountItem => ({
  id: name, name, area: "fridge", areaLabel: "Refrigeration", photo: null, values: null,
  boxes: labels.map((label, i) => ({ label, holds: holds[i] ?? null, quarters: false })),
})

describe("item names", () => {
  it("has a Spanish name for every item on the count today", () => {
    const names = [
      "Fries", "Potato rolls", "Halal ground beef", "Ground beef", "Lettuce", "Tomatoes", "Onions", "American cheese", "House sauce",
      "House sauce cups", "Yellow peppers", "Pickle chips", "Butter", "Soft serve mix", "Fry oil", "Mexican Coke", "Mexican Fanta",
      "Mexican Sprite", "Coke syrup", "Diet Coke syrup", "Coke Zero syrup", "Sprite syrup", "Fanta syrup", "Pibb syrup",
      "Hi-C syrup", "Lemonade syrup", "Foam boxes 9 x 6", "Patty paper", "20 oz cups",
    ]
    expect(names).toHaveLength(29)
    for (const n of names) expect(countNameEs(n), n).toBeTruthy()
    expect(countNameEs("Ground beef")).toBe("Carne molida")
    expect(countNameEs("  ground  BEEF ")).toBe("Carne molida")
  })

  it("covers the names count-view gives invoice lines", () => {
    for (const invoice of ["ground beef fine grnd 73/27 creekstone", "syrup coca cola classic", "peppers whole yellow", "paper patty 5x5"]) {
      expect(countNameEs(countName(invoice)), invoice).toBeTruthy()
    }
  })

  it("leaves a name it does not know in English", () => {
    expect(countNameEs("Truffle oil")).toBeNull()
    expect(nameOf(item("Truffle oil", ["Bottles"]), COUNT_TEXT.es)).toEqual({ main: "Truffle oil", sub: null })
    expect(nameOf(item("Lettuce", ["Cases"]), COUNT_TEXT.es)).toEqual({ main: "Lechuga", sub: "Lettuce" })
    expect(nameOf(item("Lettuce", ["Cases"]), COUNT_TEXT.en)).toEqual({ main: "Lettuce", sub: null })
  })
})

describe("box labels", () => {
  it("says one and many", () => {
    expect(unitEs("Cases", 2)).toBe("Cajas")
    expect(unitEs("Cases", 1)).toBe("Caja")
    expect(unitEs("Trays of patties", 1)).toBe("Charola de carne para hamburguesa")
    expect(unitEs("Thingamabobs", 2)).toBeNull()
    // A part of one is one: "½ Caja", "¼ Charola", "¾ Paquete".
    expect(unitEs("Cases", 0.5)).toBe("Caja")
    expect(unitEs("Trays", 0.25)).toBe("Charola")
    expect(unitEs("Sleeves", 0.75)).toBe("Paquete")
    expect(unitEs("Boxes", 0.5, ["Cases", "Boxes"])).toBe("Cajita")
    expect(unitEs("Cases", 1.5)).toBe("Cajas")
    expect(unitEs("Cases", 0)).toBe("Cajas")
  })

  it("tells a box from a case on the one item that has both", () => {
    expect(unitEs("Boxes", 2)).toBe("Cajas")
    expect(unitEs("Boxes", 2, ["Cases", "Boxes"])).toBe("Cajitas")
    expect(unitEs("Boxes", 1, ["Cases", "Boxes"])).toBe("Cajita")
  })

  it("has Spanish for every box label on the count today", () => {
    const labels = ["Cases", "Bags", "Chubs", "Trays of patties", "Heads", "Trays", "Trays of sliced onions", "Trays of chopped onions", "Sleeves",
      "Cases of sauce bags", "Loose sauce bags", "Sauce bottles", "Buckets", "Jars", "Boxes", "Sticks", "Cartons"]
    for (const l of labels) expect(unitEs(l, 2), l).toBeTruthy()
  })

  it("says what was counted in the page's language, falling back box by box", () => {
    const coke = item("Mexican Coke", ["Cases", "Bottles", "Thingamabobs"])
    expect(sayValues(coke, [2, 1, 3], COUNT_TEXT.es)).toBe("2 cajas, 1 botella, 3 thingamabobs")
    expect(sayValues(coke, [1, 4, 0], COUNT_TEXT.en)).toBe("1 case, 4 bottles")
    expect(sayValues(coke, [0, 0, 0], COUNT_TEXT.es)).toBe(COUNT_TEXT.es.noneBtn)
    expect(unitOf(coke, "Cases", 1, COUNT_TEXT.es)).toBe("Caja")
  })

  it("says what one of a box holds, when the list says", () => {
    const rolls = item("Potato rolls", ["Cases", "Bags"], ["9 Bags", null])
    expect(holdsOf(rolls, rolls.boxes[0], COUNT_TEXT.en)).toBe("1 case = 9 bags")
    expect(holdsOf(rolls, rolls.boxes[0], COUNT_TEXT.es)).toBe("1 caja = 9 bolsas")
    expect(holdsOf(rolls, rolls.boxes[1], COUNT_TEXT.es)).toBeNull()
    const one = item("Butter", ["Boxes", "Sticks"], ["1 Sticks", null])
    expect(holdsOf(one, one.boxes[0], COUNT_TEXT.en)).toBe("1 box = 1 stick")
  })
})

describe("find, one letter out", () => {
  it("finds Coke and Coca from coka, and nothing from a word that is two letters out", () => {
    expect(nameMatch("Mexican Coke", "coka")).toBe(1)
    // Two neighbouring letters swapped.
    expect(nameMatch("Lettuce", "lehcuga")).toBe(1)
    expect(nameMatch("Onions", "onoins")).toBe(1)
    expect(nameMatch("Onions", "cebolals")).toBe(1)
    expect(nameMatch("Onions", "oinosn")).toBe(0)
    expect(nameMatch("Mexican Coke", "coke")).toBe(2)
    expect(nameMatch("Mexican Coke", "koca")).toBe(1) // "Coca mexicana"
    expect(nameMatch("Lettuce", "letuce")).toBe(1) // a letter missing
    expect(nameMatch("Lettuce", "lechugaa")).toBe(1) // a letter extra
    expect(nameMatch("Lettuce", "lxtxuce")).toBe(0)
    // Too short to guess at: three letters must be there as typed.
    expect(nameMatch("Butter", "bat")).toBe(0)
    expect(nameMatch("Butter", "but")).toBe(2)
  })
})

describe("find", () => {
  it("drops capitals and accents", () => {
    expect(findKey(" Limón ")).toBe("limon")
    expect(nameMatches("Fry oil", "freir")).toBe(true)
    expect(nameMatches("Fry oil", "OIL")).toBe(true)
    expect(nameMatches("Fry oil", "")).toBe(false)
  })
})

describe("every string is in both languages", () => {
  it("has the same keys in English and Spanish", () => {
    const keys = (o: object) => Object.keys(o).sort()
    expect(keys(COUNT_TEXT.es)).toEqual(keys(COUNT_TEXT.en))
    expect(keys(CREW_TEXT.es)).toEqual(keys(CREW_TEXT.en))
  })

  it("keeps the count screens free of words written in place", () => {
    for (const f of ["item-screen", "syrup-screen", "keypad", "leave", "lists", "moments", "parts", "crew-count"]) {
      const src = readFileSync(`src/app/checks/[code]/inventory/${f}.tsx`, "utf8")
      // A JSX text node with letters in it is a string that skipped COUNT_TEXT.
      expect(src.match(/>\s*[A-Za-z][A-Za-z ]{3,}\s*</g) ?? [], f).toEqual([])
    }
  })
})
