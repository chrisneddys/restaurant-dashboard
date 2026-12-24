import { hours } from "@/lib/counter/format"
import { classify, guardSection, lazy, type StreamedSections } from "@/lib/counter/adapters/types"
import type { SectionData } from "@/lib/counter/section-data"
import { addDays, CHECK_LABEL, dayLabel, todayLA, weekdayOf } from "@/lib/checks/time"
import { checkDayHref } from "@/lib/counter/links"
import { loadPersonActivity, resolvePerson } from "@/lib/counter/adapters/person-read"
import { missingClockOuts, shiftRows, type PersonDayRow } from "@/lib/counter/person-plain"
import { loadPersonWriteUps, personOf } from "@/lib/counter/adapters/write-up-read"
import type { WriteUpRow } from "@/lib/counter/write-ups"

/**
 * One person: this week's schedule, the punches Harri flagged, the checks they
 * worked on, their write-ups and where their PIN works. Two weeks of days, so
 * one read covers the week in the headline and the lists under it.
 */

const DAYS_BACK = 14

export type PersonData = {
  /** The crew row a write-up starts from. Null for someone only Harri knows. */
  crewId: string | null
  first: string
  name: string
  where: string
  sentence: string
  /** Scheduled hours this week, "31.5 h". Null when nothing is linked to Harri. */
  week: { hours: string; shifts: number } | null
  /** Null when nothing is linked to Harri. */
  missing: number | null
  tasks: number
  shifts: PersonDayRow[]
  checks: Array<{ key: string; title: string; sub: string; href: string }>
  writeUps: WriteUpRow[]
  pins: Array<{ store: string; storeId: string; state: "works" | "off" | "none" }>
}
export type PersonSections = { person: SectionData<PersonData> }

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`
const list = (xs: string[]) => xs.join(", ").replace(/, ([^,]*)$/, " and $1")

export function getPersonSectionPromises(input: { accountId: string; id: string; now: Date }): StreamedSections<PersonSections> {
  const { accountId } = input
  return {
    person: lazy(() =>
      guardSection(
        classify(async () => {
          const person = await resolvePerson(accountId, input.id)
          if (!person) return null
          const today = todayLA(input.now)
          // Monday to Sunday, the week the schedule is published for.
          const monday = addDays(today, -((weekdayOf(today) + 6) % 7))
          const sunday = addDays(monday, 6)
          const [activity, writeUps] = await Promise.all([
            loadPersonActivity({ accountId, person, fromDay: addDays(today, -(DAYS_BACK - 1)), toDay: sunday }),
            loadPersonWriteUps(accountId, personOf(person)),
          ])
          const linked = person.harriUserId !== null
          const thisWeek = activity.shifts.filter((s) => s.day >= monday && s.day <= sunday)
          const minutes = thisWeek.reduce((n, s) => n + s.minutes, 0)
          const missing = missingClockOuts(activity.punches)
          const stores = [...new Set([...person.crew.map((c) => c.store), ...activity.shifts.map((s) => s.store)])]
          const active = person.crew.length === 0 || person.crew.some((c) => c.active)

          const parts: string[] = []
          if (!linked) parts.push(`${person.first} isn’t linked to Harri, so there are no shifts to show.`)
          else if (thisWeek.length === 0) parts.push(`${person.first} isn’t on the schedule this week.`)
          else parts.push(`${person.first} is scheduled for ${hours(minutes / 60)} over ${plural(thisWeek.length, "shift")} this week.`)
          if (missing > 0) parts.push(`Harri flagged ${plural(missing, "missing clock-out")} in the last two weeks.`)
          else if (writeUps.length > 0) parts.push(`${plural(writeUps.length, "write-up")} on file.`)

          return {
            crewId: person.crew[0]?.id ?? null,
            first: person.first,
            name: person.name,
            where: stores.length > 0 ? `${active ? "Crew" : "No longer active"} at ${list(stores)}` : "On the Harri roster",
            sentence: parts.join(" "),
            week: linked ? { hours: hours(minutes / 60), shifts: thisWeek.length } : null,
            missing: linked ? missing : null,
            tasks: activity.checks.reduce((n, c) => n + c.done, 0),
            shifts: shiftRows(activity.shifts, activity.punches, stores.length > 1),
            checks: activity.checks.map((c) => ({
              key: `${c.storeId}:${c.kind}:${c.day}`,
              title: `${CHECK_LABEL[c.kind].en} check, ${dayLabel(c.day)}`,
              sub: [
                `${stores.length > 1 ? `${c.store}. ` : ""}${plural(c.done, "task")} ticked`,
                c.notes > 0 ? plural(c.notes, "note") : null,
                c.missed.length > 0 ? `the check missed ${c.missed.length === 1 ? c.missed[0] : plural(c.missed.length, "task")}` : null,
              ].filter(Boolean).join(", "),
              href: checkDayHref({ storeId: c.storeId, day: c.day, kind: c.kind }),
            })),
            writeUps,
            pins: person.crew.map((c) => ({ store: c.store, storeId: c.storeId, state: !c.active ? ("off" as const) : c.hasPin ? ("works" as const) : ("none" as const) })),
          }
        }, { retryAction: "person", isEmpty: (d) => d === null, emptyReason: "gone" }) as Promise<SectionData<PersonData>>,
        "person",
      ),
    ),
  }
}
