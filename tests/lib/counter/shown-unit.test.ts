import { describe, expect, it } from "vitest"
import type { PriceMove } from "@/lib/counter/price-move"
import { amountWords, moveInShownUnit, priceWords, shownUnit } from "@/lib/counter/shown-unit"

const at = (name: string, recipeUnit: string, layers: unknown[] = []) => shownUnit({ name, recipeUnit, layers: layers.length ? [layers] : [] })
const L = (label: string, qty: number, of: string, per: number) => ({ label, qty, of, per })

describe("the unit an ingredient is shown in", () => {
  it("bottles, boxes, jugs and packets have a size even with nothing on the count list", () => {
    expect(at("soda coke mexican glass", "ml")).toMatchObject({ one: "bottle", noun: "bottles", per: 500 })
    expect(at("soda sprite mexican glass crv inc", "ml")).toMatchObject({ one: "bottle", per: 500 })
    // Its list row only knows the case, so the bottle size stands in.
    const water = at("water crystal geyser spring", "oz", [L("Cases", 591.5, "oz", 591.5)])
    expect(water.one).toBe("bottle")
    expect(water.per).toBeCloseTo(16.9)
    expect(at("syrup diet coca cola", "gal")).toMatchObject({ one: "box", per: 5 })
    expect(at("lyon medium syrup chocolate free flow", "gal")).toMatchObject({ one: "jug", per: 1 })
    expect(at("ketchup packets foil", "g")).toMatchObject({ one: "packet", per: 9 })
    expect(at("mustard packets 5.5gr", "g")).toMatchObject({ one: "packet", per: 5.5 })
    expect(at("keyston sanitizer multi quat liq", "gal")).toMatchObject({ one: "jug", per: 1 })
  })

  it("fries are bags though recipes weigh them; beef, tomatoes and onions stay lb", () => {
    expect(at("lamb potato fry ss 1/4 stealth", "lb", [L("Cases", 6, "Bags", 27), L("Bags", 4.5, "lb", 4.5)])).toMatchObject({ noun: "bags", per: 4.5 })
    expect(at("ground beef fine grnd 73/27 creekstone", "lb", [L("Cases", 80.4, "lb", 80.4)])).toMatchObject({ noun: "lb", per: 1 })
    expect(at("imported fresh tomato bulk 5x6 fresh", "lb", [L("Cases", 25, "lb", 25)])).toMatchObject({ noun: "lb", per: 1 })
  })

  it("house sauce is bags, never the smaller sauce bottles or the case of bags", () => {
    const layers = [L("Cases of sauce bags", 4, "Loose sauce bags", 256), L("Loose sauce bags", 64, "oz", 64), L("Sauce bottles", 37.9, "oz", 37.9)]
    expect(at("chris & eddy's house sauce", "oz", layers)).toMatchObject({ noun: "bags", per: 64 })
    expect(at("chris & eddy's house sauce cup 1.5 oz", "each")).toMatchObject({ noun: "cups", per: 1 })
  })

  it("lettuce and pickles take their size from the list, and stay as they are without one", () => {
    expect(at("packer lettuce boston hydroponic", "leaf", [L("Cases", 12, "Heads", 240), L("Heads", 20, "leaf", 20)])).toMatchObject({ one: "head", per: 20 })
    expect(at('pickle chips sandwich cut 1/8"', "chip", [L("Buckets", 2700, "chip", 2700)])).toMatchObject({ one: "bucket", per: 2700 })
    expect(at('pickle chips sandwich cut 1/8"', "chip", [{ ...L("Buckets", 0, "chip", 0), unsized: true }])).toMatchObject({ one: "chip", noun: "chips", per: 1 })
  })

  it("paper goods are named for what they are, not the last word on the bill", () => {
    expect(at("can liner 40 x 46 1.5 mil black roll", "each").noun).toBe("liners")
    expect(at("tray pulp 4-cup carrier 8-32 oz", "each").noun).toBe("carriers")
    expect(at("straw 7.75 plastic giant clear wrapped", "each").noun).toBe("straws")
    expect(at("container foam hinged white 9x6.5x2.5", "each").noun).toBe("boxes")
  })
})

describe("prices and amounts in that unit", () => {
  const bottle = at("soda coke mexican glass", "ml")
  it("reads as a person says it", () => {
    expect(priceWords(39.43 / 12000, bottle)).toBe("$1.64 a bottle")
    expect(amountWords(120_000, bottle)).toBe("240 bottles")
    expect(amountWords(500, bottle)).toBe("1 bottle")
    expect(amountWords(144.4, at("onion", "lb"))).toBe("144 lb")
  })

  it("converts a move's prices and volume and carries its percent and money untouched", () => {
    const m = {
      id: "coke", name: "soda coke mexican glass", recipeUnit: "ml", recipes: 1, latest: 0.004, latestAt: new Date(), baseline: 0.003,
      move: 1 / 3, volume30: 60_000, impact30: 60, held: false, packVaries: false,
      readings: [{ at: new Date(), cost: 0.004, qty: 12_000, key: "k", shape: 12_000 }], setAside: [],
    } satisfies PriceMove
    const s = moveInShownUnit(m, bottle)
    expect(s).toMatchObject({ recipeUnit: "bottle", move: m.move, impact30: 60, boughtText: "120 bottles" })
    expect(s.latest).toBeCloseTo(2)
    expect(s.baseline).toBeCloseTo(1.5)
    expect((s.latest - s.baseline) * s.volume30).toBeCloseTo(m.impact30)
    expect(s.readings[0]).toMatchObject({ qty: 24 })
  })
})
