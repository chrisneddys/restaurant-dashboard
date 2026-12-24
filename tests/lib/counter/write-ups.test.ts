import { describe, expect, it } from "vitest"
import { nextStep, personKeysOf, SIGNATURE_PATH, strokesToPath, summarizeWriteUps, type WriteUpRow } from "@/lib/counter/write-ups"

const row = (id: string, personKey: string, day: string, o: Partial<WriteUpRow> = {}): WriteUpRow => ({
  id, personKey, person: personKey, storeId: "s", store: "Hollywood", day, reason: "late", what: "", step: "verbal", signed: true, ...o,
})

describe("write-ups", () => {
  it("moves a person one step on from the highest they have", () => {
    expect([[], ["verbal"], ["written", "verbal"], ["final"]].map(nextStep)).toEqual(["verbal", "written", "final", null])
  })

  it("treats one person at two stores as one, by Harri id, else by name", () => {
    const keys = personKeysOf([
      { harriUserId: 9, personName: "Ana Ruiz", crewMemberId: "c1" },
      { harriUserId: null, personName: " Ana  ruiz", crewMemberId: "c2" },
      { harriUserId: null, personName: "Maria", crewMemberId: "c3" },
      { harriUserId: null, personName: "Maria", crewMemberId: "c4" },
      { harriUserId: null, personName: "Lee Park", crewMemberId: "c5" },
      { harriUserId: null, personName: "lee park", crewMemberId: null },
    ])
    expect(keys[1]).toBe(keys[0])
    expect(keys[3]).not.toBe(keys[2])
    expect(keys[5]).toBe(keys[4])
  })

  it("counts the last 90 days, the 90 before, and who has more than one", () => {
    const s = summarizeWriteUps(
      [row("1", "Danny", "2026-12-20", { signed: false }), row("2", "Ana", "2026-12-01"), row("3", "Danny", "2026-11-01", { step: "final" }), row("4", "Danny", "2026-09-01")],
      "2026-12-22",
    )
    expect(s).toMatchObject({ count: 3, before: 1, people: 2, unsigned: 1 })
    expect(s.repeat).toEqual([{ personKey: "Danny", person: "Danny", times: 2, sub: "Late each time. Has a final warning", latestId: "1" }])
    expect(s.sentence).toBe("2 people were written up 3 times in the last 90 days. Danny has the most, with 2.")
  })

  it("says so when nobody has been written up", () => {
    expect(summarizeWriteUps([], "2026-12-22").sentence).toBe("Nobody has been written up yet.")
  })

  it("draws a signature the server accepts, and refuses anything else", () => {
    const path = strokesToPath([[{ x: 1.4, y: 2 }, { x: 900, y: -4 }], [{ x: 5, y: 5 }]])
    expect(path).toBe("M1 2 L600 0")
    expect(SIGNATURE_PATH.test(path)).toBe(true)
    expect(SIGNATURE_PATH.test('M1 2 L3 4"/><script>')).toBe(false)
    expect(SIGNATURE_PATH.test("")).toBe(false)
  })
})
