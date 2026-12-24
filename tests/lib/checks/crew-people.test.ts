import { describe, it, expect } from "vitest"
import {
  agoWords, findPeople, freePin, isStuck, lastCheckWords, listWords, midSentence, patchPeople, pinProblem, pinsAt,
  type CrewPerson, type CrewSpot,
} from "@/lib/checks/crew-people"

const spot = (o: Partial<CrewSpot>): CrewSpot => ({
  crewId: "c", storeId: "g", store: "Glendale", phone: "+18185550123", email: "", pin: "4829", active: true, canCount: false, offReason: null, emailedAt: null, link: "", ...o,
})
const person = (o: Partial<CrewPerson>): CrewPerson => ({
  id: "c", firstName: "Ana", lastName: "Ruiz", email: "", phone: "+18185550123", fromHarri: true, isNew: false,
  spots: [spot({})], last: null, longAgo: false, mornings: [], nights: [], ...o,
})
const ana = person({ id: "a", spots: [spot({ crewId: "a" })] })
const kevin = person({
  id: "k1", firstName: "Kevin", lastName: "Brown", phone: "+13105550199",
  spots: [spot({ crewId: "k1", pin: "7391" }), spot({ crewId: "k2", storeId: "h", store: "Hollywood", pin: "2846" })],
})
const stuck = person({ id: "s", firstName: "Zed", phone: "", spots: [spot({ crewId: "s", storeId: "h", store: "Hollywood", pin: "9035" })] })
const off = person({ id: "o", firstName: "Abe", spots: [spot({ crewId: "o", pin: null, active: false })] })
const all = [off, ana, kevin, stuck]
const ids = (p: CrewPerson[]) => p.map((x) => x.id)

describe("who the list shows", () => {
  it("puts whoever can't be sent a PIN first and whoever is off last", () => {
    expect(ids(findPeople(all, "", ""))).toEqual(["s", "a", "k1", "o"])
  })
  it("keeps a two-store person under both store tabs", () => {
    expect(ids(findPeople(all, "g", ""))).toEqual(["a", "k1", "o"])
    expect(ids(findPeople(all, "h", ""))).toEqual(["s", "k1"])
  })
  it("finds by name, store, and part of a phone number however it is typed", () => {
    expect(ids(findPeople(all, "", " kevin b"))).toEqual(["k1"])
    expect(ids(findPeople(all, "", "hollywood"))).toEqual(["s", "k1"])
    expect(ids(findPeople(all, "", "(310) 555"))).toEqual(["k1"])
  })
  it("doesn't call someone who is off stuck", () => {
    expect(isStuck(stuck)).toBe(true)
    expect(isStuck({ ...off, phone: "" })).toBe(false)
  })
})

describe("PINs", () => {
  it("only counts the same store, and not the person's own", () => {
    expect([...pinsAt(all, "g")].sort()).toEqual(["4829", "7391"])
    expect([...pinsAt(all, "g", "k1")]).toEqual(["4829"])
    expect([...pinsAt(all, "h")].sort()).toEqual(["2846", "9035"])
  })
  it("refuses a taken or easy PIN, and says nothing until four digits are in", () => {
    const taken = new Set(["4829"])
    expect(pinProblem("482", taken)).toBeNull()
    expect(pinProblem("4829", taken)).toMatch(/Someone else/)
    expect(pinProblem("1111", taken)).toMatch(/Too easy/)
    expect(pinProblem("5072", taken)).toBeNull()
  })
  it("picks four digits that are free and not easy", () => {
    const taken = new Set(["4829"])
    for (let i = 0; i < 200; i++) {
      const pin = freePin(taken)
      expect(pin).toMatch(/^\d{4}$/)
      expect(pinProblem(pin, taken)).toBeNull()
    }
  })
})

describe("a change shown before it saves", () => {
  it("touches only the places named, and the person once", () => {
    const [, , k] = patchPeople(all, { crewIds: ["k2"], spot: { active: false } })
    expect(k.spots.map((s) => s.active)).toEqual([true, false])
    const named = patchPeople(all, { crewIds: ["k1", "k2"], person: { firstName: "Kev" } })
    expect(named.map((p) => p.firstName)).toEqual(["Abe", "Ana", "Kev", "Zed"])
  })
})

describe("words", () => {
  it("says the last check the way a person would", () => {
    const today = "2026-12-24" // a Thursday
    expect(lastCheckWords("2026-12-24", "EVENING", today)).toBe("Tonight")
    expect(lastCheckWords("2026-12-23", "EVENING", today)).toBe("Last night")
    expect(lastCheckWords("2026-12-23", "MORNING", today)).toBe("Yesterday morning")
    expect(lastCheckWords("2026-12-22", "EVENING", today)).toBe("Tuesday night")
    expect(lastCheckWords("2026-11-28", "EVENING", today)).toBe("Nov 28")
    expect(midSentence("Last night")).toBe("last night")
    expect(midSentence("Tuesday night")).toBe("Tuesday night")
  })
  it("counts time and names", () => {
    expect([agoWords(1), agoWords(59), agoWords(60), agoWords(2880)]).toEqual(["1 minute ago", "59 minutes ago", "1 hour ago", "2 days ago"])
    expect(listWords(["Ana"])).toBe("Ana")
    expect(listWords(["Ana", "Jose", "Kim"])).toBe("Ana, Jose and Kim")
  })
})
