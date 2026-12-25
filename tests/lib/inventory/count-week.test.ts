import { describe, expect, it } from "vitest"
import { countTargetWeek, countWeekFrom, countWeekStart, countWeekView, doneAtOf, filedStamp, filedWeekOf, flowMarks, isFiledStamp, isWeekStartDay, lateWindowEnd, moveCandidates, movedCountedAt, moveTarget } from "@/lib/inventory/count-week"

/**
 * The count week: Monday to Sunday at the restaurant (Los Angeles), turning
 * over at 4:00 am Monday so a count finished after Sunday's 2:00 am close
 * still belongs to the week it counted.
 */
describe("countWeekStart", () => {
  // December 2026: Monday the 7th. Los Angeles is UTC-8.
  const monday4am = new Date("2026-12-07T12:00:00Z")

  it("is 4:00 am on the Monday of the week", () => {
    expect(countWeekStart(new Date("2026-12-09T20:00:00Z"))).toEqual(monday4am) // Wed noon
    expect(countWeekStart(new Date("2026-12-07T12:00:00Z"))).toEqual(monday4am) // Mon 4:00 am exactly
    expect(countWeekStart(new Date("2026-12-14T03:00:00Z"))).toEqual(monday4am) // Sun 7 pm
  })

  it("keeps the small hours of Monday in the week before", () => {
    // Mon 14 Dec, 1:30 am: Sunday night's count, still last week.
    expect(countWeekStart(new Date("2026-12-14T09:30:00Z"))).toEqual(monday4am)
    // Mon 14 Dec, 4:00 am: the new week.
    expect(countWeekStart(new Date("2026-12-14T12:00:00Z"))).toEqual(new Date("2026-12-14T12:00:00Z"))
  })

  it("follows daylight saving", () => {
    // July: Los Angeles is UTC-7. Monday 6 July 2026, 4:00 am is 11:00 UTC.
    expect(countWeekStart(new Date("2026-07-08T18:00:00Z"))).toEqual(new Date("2026-07-06T11:00:00Z"))
  })
})

/**
 * A week stays open until someone counts it (owner, 2026-12-17). December
 * 2026, Los Angeles UTC-8: the week ending Sun Dec 13 turns over at Mon Dec 14
 * 4:00 am (12:00 UTC); Wed Dec 16 4:00 am is 12:00 UTC.
 */
describe("countTargetWeek", () => {
  const nothingIn = { previousWeekHasFinishedCount: false }
  const lastWeekIn = { previousWeekHasFinishedCount: true }
  const dec14 = new Date("2026-12-14T12:00:00Z") // this week's start
  const lastMinuteOfDec13Week = new Date("2026-12-14T11:59:00Z")

  it("Sun 11 pm is that week's own count, stamped with the time", () => {
    const now = new Date("2026-12-14T07:00:00Z")
    const t = countTargetWeek(now, nothingIn)
    expect(t).toMatchObject({ week: "current", late: false, endDay: "2026-12-13", canChoose: false })
    expect(t.countedAt).toEqual(now)
  })

  it("Mon 3:59 am is still the week ending Sunday, not late", () => {
    const now = new Date("2026-12-14T11:59:00Z")
    expect(countTargetWeek(now, nothingIn)).toMatchObject({ week: "current", late: false, endDay: "2026-12-13" })
  })

  it("Mon 4:01 am with last week never counted fills last week in", () => {
    const now = new Date("2026-12-14T12:01:00Z")
    const t = countTargetWeek(now, nothingIn)
    expect(t).toMatchObject({ week: "previous", late: true, endDay: "2026-12-13", startDay: "2026-12-07", byDefault: "previous", canChoose: true })
    expect(t.countedAt).toEqual(lastMinuteOfDec13Week)
    expect(t.end).toEqual(dec14)
    expect(t.start).toEqual(new Date("2026-12-07T12:00:00Z"))
  })

  it("Mon 4:01 am with last week counted is this week's", () => {
    const now = new Date("2026-12-14T12:01:00Z")
    const t = countTargetWeek(now, lastWeekIn)
    expect(t).toMatchObject({ week: "current", late: false, endDay: "2026-12-20", canChoose: false })
    expect(t.countedAt).toEqual(now)
    expect(t.start).toEqual(dec14)
  })

  it("Hollywood, Mon 10:13 am, last week empty: last week", () => {
    const t = countTargetWeek(new Date("2026-12-14T18:13:00Z"), nothingIn)
    expect(t).toMatchObject({ week: "previous", endDay: "2026-12-13" })
  })

  it("Tuesday is still in the window", () => {
    expect(countTargetWeek(new Date("2026-12-15T20:00:00Z"), nothingIn)).toMatchObject({ week: "previous", endDay: "2026-12-13" })
    expect(countTargetWeek(new Date("2026-12-15T20:00:00Z"), lastWeekIn)).toMatchObject({ week: "current", endDay: "2026-12-20" })
  })

  it("Wed 3:59 am is the last minute of the window", () => {
    expect(countTargetWeek(new Date("2026-12-16T11:59:00Z"), nothingIn)).toMatchObject({ week: "previous", endDay: "2026-12-13" })
  })

  it("from Wed 4:01 am a count is always this week's, choice or not", () => {
    const now = new Date("2026-12-16T12:01:00Z")
    expect(countTargetWeek(now, nothingIn)).toMatchObject({ week: "current", endDay: "2026-12-20", canChoose: false })
    expect(countTargetWeek(now, { ...nothingIn, choice: "previous" })).toMatchObject({ week: "current" })
  })

  it("an explicit choice overrides the default inside the window", () => {
    const now = new Date("2026-12-14T18:13:00Z")
    const t = countTargetWeek(now, { ...nothingIn, choice: "current" })
    expect(t).toMatchObject({ week: "current", late: false, endDay: "2026-12-20", byDefault: "previous", canChoose: true })
    expect(t.countedAt).toEqual(now)
    expect(countTargetWeek(now, { ...nothingIn, choice: "previous" })).toMatchObject({ week: "previous" })
  })

  it("no choice of last week once it has a count", () => {
    expect(countTargetWeek(new Date("2026-12-14T18:13:00Z"), { ...lastWeekIn, choice: "previous" })).toMatchObject({ week: "current" })
  })

  it("with this week already counted and last week empty, only last week is left", () => {
    const t = countTargetWeek(new Date("2026-12-15T18:00:00Z"), { previousWeekHasFinishedCount: false, currentWeekHasFinishedCount: true, choice: "current" })
    expect(t).toMatchObject({ week: "previous", canChoose: false })
  })

  it("follows daylight saving when clocks fall back (week ending Sun Nov 1, 2026)", () => {
    // Clocks went back Sun Nov 1 2026, 2:00 am. Mon Nov 2 4:00 am is UTC-8 = 12:00 UTC;
    // the week before began Mon Oct 26 4:00 am, UTC-7 = 11:00 UTC.
    const t = countTargetWeek(new Date("2026-11-02T18:00:00Z"), nothingIn)
    expect(t).toMatchObject({ week: "previous", endDay: "2026-11-01" })
    expect(t.start).toEqual(new Date("2026-10-26T11:00:00Z"))
    expect(t.end).toEqual(new Date("2026-11-02T12:00:00Z"))
    expect(t.countedAt).toEqual(new Date("2026-11-02T11:59:00Z"))
  })

  it("follows daylight saving when clocks spring forward (week ending Sun Mar 8, 2026)", () => {
    // Clocks went forward Sun Mar 8 2026. Mon Mar 9 4:00 am is UTC-7 = 11:00 UTC; Mon Mar 2 4:00 am was UTC-8 = 12:00 UTC.
    const t = countTargetWeek(new Date("2026-03-09T17:00:00Z"), nothingIn)
    expect(t).toMatchObject({ week: "previous", endDay: "2026-03-08" })
    expect(t.start).toEqual(new Date("2026-03-02T12:00:00Z"))
    expect(t.end).toEqual(new Date("2026-03-09T11:00:00Z"))
    expect(t.countedAt).toEqual(new Date("2026-03-09T10:59:00Z"))
    // Mon 3:30 am, after the change: still the week ending Sunday.
    expect(countTargetWeek(new Date("2026-03-09T10:30:00Z"), nothingIn)).toMatchObject({ week: "current", endDay: "2026-03-08" })
  })
})

describe("the filing stamp", () => {
  it("is recognised, and a counting time is not", () => {
    expect(isFiledStamp(new Date("2026-12-14T11:59:00Z"))).toBe(true)
    expect(isFiledStamp(new Date("2026-12-14T11:59:00.001Z"))).toBe(false)
    expect(isFiledStamp(new Date("2026-12-14T07:59:00Z"))).toBe(false)
  })

  it("reads an open count's week back from it", () => {
    const now = new Date("2026-12-14T18:13:00Z")
    expect(filedWeekOf(new Date("2026-12-14T11:59:00Z"), now)).toBe("previous")
    expect(filedWeekOf(new Date("2026-12-14T18:00:00Z"), now)).toBe("current")
    // Opened Sunday 10 pm and still open: it goes to the week it was started in.
    expect(filedWeekOf(new Date("2026-12-14T06:00:00Z"), now)).toBe("previous")
  })
})

describe("countWeekView", () => {
  it("says the week, that it fills last week in, and the way out", () => {
    const now = new Date("2026-12-14T18:13:00Z")
    expect(countWeekView(countTargetWeek(now, { previousWeekHasFinishedCount: false }))).toEqual({
      endDay: "2026-12-13",
      late: true,
      switchTo: { week: "current", endDay: "2026-12-20" },
    })
    expect(countWeekView(countTargetWeek(now, { previousWeekHasFinishedCount: false, choice: "current" }))).toEqual({
      endDay: "2026-12-20",
      late: false,
      switchTo: { week: "previous", endDay: "2026-12-13" },
    })
  })

  it("is quiet in the normal case", () => {
    expect(countWeekView(countTargetWeek(new Date("2026-12-17T18:00:00Z"), { previousWeekHasFinishedCount: false }))).toEqual({
      endDay: "2026-12-20",
      late: false,
      switchTo: null,
    })
  })
})

describe("moving a finished count", () => {
  const week = countWeekFrom("2026-12-07")

  it("keeps the real finish when it falls in the week", () => {
    const at = new Date("2026-12-13T20:00:00Z")
    expect(movedCountedAt(week, at)).toEqual(at)
  })

  it("files it a minute before the week's end otherwise", () => {
    expect(movedCountedAt(week, new Date("2026-12-14T18:13:00Z"))).toEqual(new Date("2026-12-14T11:59:00Z"))
    expect(movedCountedAt(week, null)).toEqual(new Date("2026-12-14T11:59:00Z"))
  })

  it("offers this week and the three before that have no count", () => {
    const now = new Date("2026-12-17T18:00:00Z")
    const got = moveCandidates(now, [new Date("2026-12-14T18:13:00Z"), new Date("2026-11-29T20:00:00Z")])
    expect(got.map((w) => w.endDay)).toEqual(["2026-12-13", "2026-12-06"])
  })

  it("never stamps the future: this week only when the inventory was really finished in it", () => {
    const now = new Date("2026-12-17T18:00:00Z") // Thu Dec 17
    const thisWeek = countWeekFrom("2026-12-14")
    const none = { completedAt: null, before: null, after: null }
    // Finished Mon Dec 14 10 am LA, filed to last week: back to this week at its real finish.
    expect(moveTarget(thisWeek, { ...none, completedAt: new Date("2026-12-14T18:13:00Z") }, now)).toEqual({ ok: true, countedAt: new Date("2026-12-14T18:13:00Z") })
    // Finished last week: this week would need a stamp a minute before Mon Dec 21, in the future.
    expect(moveTarget(thisWeek, { ...none, completedAt: new Date("2026-12-10T18:00:00Z") }, now)).toEqual({ ok: false, why: "not-over" })
    expect(moveTarget(countWeekFrom("2026-12-21"), none, now)).toEqual({ ok: false, why: "future" })
    // And so it is never offered.
    expect(moveCandidates(now, [new Date("2026-12-07T20:00:00Z")], { ...none, completedAt: new Date("2026-12-07T20:00:00Z") }).map((w) => w.endDay)).toEqual(["2026-12-06", "2026-11-29"])
    expect(moveCandidates(now, [], { ...none, completedAt: new Date("2026-12-14T18:13:00Z") }).map((w) => w.endDay)[0]).toBe("2026-12-20")
  })

  it("never reorders a store's inventories: the new time stays strictly between its neighbours'", () => {
    const now = new Date("2026-12-17T18:00:00Z")
    // This one was finished Mon Dec 14; the one before it is in the week ending Dec 6.
    const facts = { completedAt: new Date("2026-12-14T18:13:00Z"), before: new Date("2026-12-07T05:00:00Z"), after: null }
    expect(moveTarget(countWeekFrom("2026-12-07"), facts, now)).toEqual({ ok: true, countedAt: new Date("2026-12-14T11:59:00Z") })
    // Back past the one before it: refused, and not offered.
    expect(moveTarget(countWeekFrom("2026-11-23"), facts, now)).toEqual({ ok: false, why: "order" })
    expect(moveCandidates(now, [new Date("2026-12-07T05:00:00Z")], facts).map((w) => w.endDay)).toEqual(["2026-12-20", "2026-12-13"])
    // Forward past the one after it.
    const older = { completedAt: new Date("2026-11-24T18:00:00Z"), before: null, after: new Date("2026-12-07T05:00:00Z") }
    expect(moveTarget(countWeekFrom("2026-12-07"), older, now)).toEqual({ ok: false, why: "order" })
    expect(moveTarget(countWeekFrom("2026-11-16"), older, now)).toEqual({ ok: true, countedAt: new Date("2026-11-23T11:59:00Z") })
  })

  it("knows a Monday", () => {
    expect(isWeekStartDay("2026-12-07")).toBe(true)
    expect(isWeekStartDay("2026-12-08")).toBe(false)
    expect(isWeekStartDay("2026-02-30")).toBe(false)
    expect(isWeekStartDay("nope")).toBe(false)
  })
})

describe("when an inventory was really done, and where its stretch is cut", () => {
  const week = countWeekFrom("2026-12-07")
  const stamp = filedStamp(week) // 3:59 am Mon Dec 14 LA

  it("done is the last line saved, else when it was sent; a line changed after sending is not counting", () => {
    const sent = new Date("2026-12-16T20:00:00Z")
    expect(doneAtOf({ countedAt: stamp, completedAt: sent, lastLineAt: new Date("2026-12-14T18:13:00Z") })).toEqual(new Date("2026-12-14T18:13:00Z"))
    expect(doneAtOf({ countedAt: stamp, completedAt: sent, lastLineAt: null })).toEqual(sent)
    expect(doneAtOf({ countedAt: stamp, completedAt: sent, lastLineAt: new Date("2026-12-17T20:00:00Z") })).toEqual(sent)
    expect(doneAtOf({ countedAt: stamp, completedAt: null, lastLineAt: null })).toEqual(stamp)
  })

  it("a filed stamp is cut at when it was really done; any other inventory at its countedAt", () => {
    const before = { countedAt: new Date("2026-12-07T05:00:00Z"), doneAt: new Date("2026-12-07T05:00:00Z") }
    const late = { countedAt: stamp, doneAt: new Date("2026-12-14T18:13:00Z") }
    const after = { countedAt: new Date("2026-12-21T05:00:00Z"), doneAt: new Date("2026-12-21T05:00:00Z") }
    expect(flowMarks([before, late, after])).toEqual([before.countedAt, late.doneAt, after.countedAt])
    // Not a filed stamp: its own time, whatever the last line says.
    const onTime = { countedAt: new Date("2026-12-14T06:00:00Z"), doneAt: new Date("2026-12-16T20:00:00Z") }
    expect(flowMarks([before, onTime])).toEqual([before.countedAt, onTime.countedAt])
  })

  it("falls back to countedAt when the real time would put two marks out of order", () => {
    const late = { countedAt: stamp, doneAt: new Date("2026-12-21T06:00:00Z") }
    const next = { countedAt: new Date("2026-12-21T05:00:00Z"), doneAt: new Date("2026-12-21T05:00:00Z") }
    expect(flowMarks([late, next])).toEqual([stamp, next.countedAt])
    // Done before the inventory before it was filed.
    const prev = { countedAt: new Date("2026-12-07T05:00:00Z"), doneAt: new Date("2026-12-07T05:00:00Z") }
    const odd = { countedAt: stamp, doneAt: new Date("2026-12-05T05:00:00Z") }
    expect(flowMarks([prev, odd])).toEqual([prev.countedAt, stamp])
  })

  it("a late inventory may still be filed until Wednesday 4:00 am", () => {
    expect(lateWindowEnd(week)).toEqual(new Date("2026-12-16T12:00:00Z"))
  })
})
