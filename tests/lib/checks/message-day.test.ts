// Which day a message stands under. A night check runs past midnight and is
// still that night; a message written for a later day says when it was sent.

import { describe, expect, it } from "vitest"
import { openOn, sentAt } from "@/lib/checks/message-types"

const m = (id: string, day: string, at: string) => ({ id, day, at: Date.parse(at) })

describe("a conversation by day", () => {
  it("says the weekday only when it was written on another day", () => {
    expect(sentAt(m("a", "2026-12-24", "2026-12-25T01:30:00Z"))).toBe("5:30 pm")
    expect(sentAt(m("a", "2026-12-24", "2026-12-25T09:30:00Z"))).toBe("1:30 am")
    expect(sentAt(m("a", "2026-12-26", "2026-12-24T23:27:00Z"))).toBe("Thu 3:27 pm")
  })

  it("folds what is before the day, unless something there must show", () => {
    const list = [m("a", "2026-12-22", "2026-12-23T01:00:00Z"), m("b", "2026-12-23", "2026-12-24T01:00:00Z"), m("d", "2026-12-26", "2026-12-24T23:00:00Z"), m("c", "2026-12-24", "2026-12-25T01:00:00Z")]
    const open = (keep: string) => {
      const r = openOn(list, "2026-12-24", (x) => x.id === keep)
      return r.list.slice(r.earlier).map((x) => x.id).join("")
    }
    expect(open("")).toBe("cd")
    expect(open("b")).toBe("bcd")
  })
})
