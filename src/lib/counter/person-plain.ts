import { checkTaskHref, storeDayHref } from "@/lib/counter/links"
import { MISSED_CLOCK_IN_CODES, MISSED_CLOCK_OUT_CODES } from "@/lib/counter/time-records"
import type { WriteUpAttachment } from "@/lib/counter/write-ups"
import { CHECK_LABEL, dayLabel, minutesLabel, type CheckKindName } from "@/lib/checks/time"

/**
 * One person's days, in words. Pure, no database.
 *
 * Harri publishes a schedule per person and hours worked only per role, so
 * nothing here says a person "worked" some hours: they are scheduled hours,
 * the same reading Labor's People tab prints. It also never says when a punch
 * was fixed, so a missing one is "flagged", never "still open".
 */

export type PersonShift = {
  id: string
  storeId: string
  store: string
  day: string
  /** Store wall clock written as if it were UTC, as Harri sends it. */
  start: string
  end: string
  minutes: number
}
export type PersonPunch = { id: string; storeId: string; store: string; day: string; code: string; lateMin: number | null }
export type PersonCheck = {
  storeId: string
  store: string
  kind: CheckKindName
  day: string
  /** Tasks this person ticked. */
  done: number
  notes: number
  /** Every task on that check nobody ticked. */
  missed: string[]
}

/** "4:02 pm" off a wall clock written as UTC. */
export function wallClock(iso: string): string {
  const d = new Date(iso)
  return minutesLabel(d.getUTCHours() * 60 + d.getUTCMinutes())
}

export const hoursText = (minutes: number): string => {
  const h = Math.round((minutes / 60) * 10) / 10
  return `${Number.isInteger(h) ? h : h.toFixed(1)} h`
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/**
 * What Harri flagged on one shift, most serious first. It flags "no clock-in"
 * ten minutes past the start and then "late" once the person does clock in, so
 * a late clock-in the same day answers the missing one: only the late is said.
 */
export function shiftFlags(punches: readonly PersonPunch[]): { noClockOut: boolean; words: string[] } {
  const noClockOut = punches.some((p) => MISSED_CLOCK_OUT_CODES.has(p.code))
  const late = punches.find((p) => p.code === "LATE_CLOCK_IN")
  const noClockIn = !late && punches.some((p) => MISSED_CLOCK_IN_CODES.has(p.code))
  const words: string[] = []
  if (noClockOut) words.push("no clock-out flagged")
  if (noClockIn) words.push("no clock-in flagged")
  if (late) words.push(late.lateMin ? `clocked in ${plural(late.lateMin, "minute")} late` : "clocked in late")
  return { noClockOut, words }
}

export type PersonDayRow = {
  key: string
  day: string
  title: string
  sub: string
  end: string
  bad: boolean
  href: string
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

/** The shift list: every scheduled shift, and a flagged day that has no shift on file, newest first. */
export function shiftRows(shifts: readonly PersonShift[], punches: readonly PersonPunch[], manyStores: boolean): PersonDayRow[] {
  const rows: PersonDayRow[] = []
  const used = new Set<string>()
  for (const s of shifts) {
    const mine = punches.filter((p) => p.storeId === s.storeId && p.day === s.day)
    mine.forEach((p) => used.add(p.id))
    const flags = shiftFlags(mine)
    rows.push({
      key: s.id,
      day: s.day,
      title: dayLabel(s.day),
      sub: [
        `Scheduled ${wallClock(s.start)} to ${wallClock(s.end)}${manyStores ? `, ${s.store}` : ""}`,
        ...flags.words.map(cap),
      ].join(". "),
      end: flags.noClockOut ? "No clock-out" : hoursText(s.minutes),
      bad: flags.noClockOut,
      href: storeDayHref(s.storeId, s.day),
    })
  }
  const loose = new Map<string, PersonPunch[]>()
  for (const p of punches) if (!used.has(p.id)) loose.set(`${p.storeId}:${p.day}`, [...(loose.get(`${p.storeId}:${p.day}`) ?? []), p])
  for (const [key, mine] of loose) {
    const flags = shiftFlags(mine)
    if (flags.words.length === 0) continue
    rows.push({
      key,
      day: mine[0].day,
      title: dayLabel(mine[0].day),
      sub: [`Not on the schedule we have${manyStores ? `, ${mine[0].store}` : ""}`, ...flags.words.map(cap)].join(". "),
      end: flags.noClockOut ? "No clock-out" : "",
      bad: flags.noClockOut,
      href: storeDayHref(mine[0].storeId, mine[0].day),
    })
  }
  return rows.sort((a, b) => b.day.localeCompare(a.day))
}

/** Days with a clock-out Harri flagged as missing. One a shift, however many times it was flagged. */
export function missingClockOuts(punches: readonly PersonPunch[]): number {
  return new Set(punches.filter((p) => MISSED_CLOCK_OUT_CODES.has(p.code)).map((p) => `${p.storeId}:${p.day}`)).size
}

/** What a write-up can point at: flagged punches and tasks missed on checks this person worked. Newest first. */
export function knownRecords(a: { shifts: readonly PersonShift[]; punches: readonly PersonPunch[]; checks: readonly PersonCheck[] }): WriteUpAttachment[] {
  const out: Array<WriteUpAttachment & { day: string }> = []
  const days = new Map<string, PersonPunch[]>()
  for (const p of a.punches) days.set(`${p.storeId}:${p.day}`, [...(days.get(`${p.storeId}:${p.day}`) ?? []), p])
  for (const [key, mine] of days) {
    const flags = shiftFlags(mine)
    if (flags.words.length === 0) continue
    const shift = a.shifts.find((s) => `${s.storeId}:${s.day}` === key)
    out.push({
      day: mine[0].day,
      kind: "punch",
      id: `punch:${key}`,
      label: `${cap(flags.words.join(", "))}, ${dayLabel(mine[0].day)}`,
      sub: shift ? `Scheduled ${wallClock(shift.start)} to ${wallClock(shift.end)}, ${shift.store}` : mine[0].store,
      href: storeDayHref(mine[0].storeId, mine[0].day),
    })
  }
  for (const c of a.checks) {
    for (const item of c.missed) {
      out.push({
        day: c.day,
        kind: "task",
        id: `task:${c.storeId}:${c.kind}:${c.day}:${item}`,
        label: `${item}, missed ${dayLabel(c.day)}`,
        sub: `${CHECK_LABEL[c.kind].en} check at ${c.store}. They ticked ${plural(c.done, "other task")}`,
        href: checkTaskHref({ storeId: c.storeId, kind: c.kind, item, day: c.day }),
      })
    }
  }
  return out.sort((x, y) => y.day.localeCompare(x.day)).map(({ day: _day, ...r }) => r)
}
