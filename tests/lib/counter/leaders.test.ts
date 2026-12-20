import { describe, expect, it } from "vitest"
import { averageScore, buildPeople, cleanScores, displayName, nameKey, scoreTone, seatKeys } from "@/lib/counter/leaders"

describe("leaders board", () => {
  it("keys a person by their lower-cased full name", () => {
    expect(nameKey("  Manuel   KAPOUSHIAN ")).toBe("manuel kapoushian")
    expect(displayName("maicol", "acosta")).toBe("Maicol Acosta")
    expect(displayName("Colin", "O’Connell")).toBe("Colin O’Connell")
  })

  it("has seven seats per store", () => {
    expect(seatKeys().map((s) => `${s.role}-${s.slot}`)).toEqual(["gm-0", "agm-0", "am-0", "pm-0", "lead-0", "lead-1", "lead-2"])
  })

  it("keeps only known whole scores from 1 to 5", () => {
    expect(cleanScores({ show: 5, speed: 0, acc: 3.5, guest: 6, team: "4", lead: 2, nope: 5 })).toEqual({ show: 5, lead: 2 })
    expect(cleanScores(null)).toEqual({})
  })

  it("averages only what was scored", () => {
    expect(averageScore({})).toBeNull()
    expect(averageScore({ show: 5, speed: 4 })).toBe(4.5)
    expect(scoreTone(null)).toBe("none")
    expect(scoreTone(4)).toBe("good")
    expect(scoreTone(3.2)).toBe("warn")
    expect(scoreTone(2.9)).toBe("bad")
  })

  it("merges one person's crew rows across stores and lays saved rows over them", () => {
    const people = buildPeople(
      [
        { storeId: "hw", firstName: "Manuel", lastName: "Kapoushian", jobs: ["Line Cook"] },
        { storeId: "gl", firstName: "Manuel", lastName: "Kapoushian", jobs: ["Cashier"] },
        { storeId: "gl", firstName: "Vardan", lastName: "Vanyan", jobs: [] },
        { storeId: "gone", firstName: "Old", lastName: "Store", jobs: [] },
      ],
      [
        { nameKey: "vardan vanyan", name: "Vardan Vanyan", addedByHand: false, isOwner: true, storeIds: [], job: null, scores: null, note: null },
        { nameKey: "eddy poghoyan", name: "Eddy Poghoyan", addedByHand: true, isOwner: true, storeIds: ["vn", "gl"], job: null, scores: { lead: 5 }, note: "Owner" },
        { nameKey: "manuel kapoushian", name: "Manuel Kapoushian", addedByHand: false, isOwner: false, storeIds: [], job: null, scores: { show: 4 }, note: "Strong closer" },
      ],
      ["gl", "hw", "vn"],
    )
    expect(people.map((p) => p.name)).toEqual(["Eddy Poghoyan", "Vardan Vanyan", "Manuel Kapoushian", "Old Store"])
    const manuel = people.find((p) => p.key === "manuel kapoushian")!
    expect(manuel.storeIds).toEqual(["gl", "hw"])
    expect(manuel.job).toBe("Cashier + line cook")
    expect(manuel.scores).toEqual({ show: 4 })
    expect(manuel.note).toBe("Strong closer")
    expect(manuel.addedByHand).toBe(false)
    const eddy = people.find((p) => p.key === "eddy poghoyan")!
    expect(eddy).toMatchObject({ isOwner: true, addedByHand: true, storeIds: ["gl", "vn"], initials: "EP" })
    expect(people.find((p) => p.key === "old store")!.storeIds).toEqual([])
  })
})
