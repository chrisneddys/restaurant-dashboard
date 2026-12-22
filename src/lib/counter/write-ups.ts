import { addDays } from "@/lib/checks/time"

/**
 * Employee write-ups, in words: the reasons, the steps, and the one function
 * each that counts and phrases them. Pure, no database: the list page, one
 * write-up, the person page and the form all read these.
 */

export const WRITE_UP_REASONS = [
  { id: "late", label: "Late" },
  { id: "no_show", label: "Did not show up" },
  { id: "no_clock_out", label: "No clock-out" },
  { id: "missed_task", label: "Missed a task" },
  { id: "food_safety", label: "Food safety" },
  { id: "behavior", label: "Behavior" },
  { id: "other", label: "Something else" },
] as const
export type WriteUpReason = (typeof WRITE_UP_REASONS)[number]["id"]

export const WRITE_UP_STEPS = [
  { id: "verbal", short: "Verbal", label: "Verbal warning" },
  { id: "written", short: "Written", label: "Written warning" },
  { id: "final", short: "Final", label: "Final warning" },
] as const
export type WriteUpStep = (typeof WRITE_UP_STEPS)[number]["id"]

export const REASON_IDS = WRITE_UP_REASONS.map((r) => r.id) as [WriteUpReason, ...WriteUpReason[]]
export const STEP_IDS = WRITE_UP_STEPS.map((s) => s.id) as [WriteUpStep, ...WriteUpStep[]]

export const reasonLabel = (id: string): string => WRITE_UP_REASONS.find((r) => r.id === id)?.label ?? "Something else"
export const stepShort = (id: string): string => WRITE_UP_STEPS.find((s) => s.id === id)?.short ?? id
export const stepLabel = (id: string): string => WRITE_UP_STEPS.find((s) => s.id === id)?.label ?? id

/** What a write-up points at. `href` is a desk path. */
export type WriteUpAttachment = { kind: "punch" | "task"; id: string; label: string; sub: string; href: string }

/** One line of the list, as the client gets it. */
export type WriteUpRow = {
  id: string
  /** One person, whichever store the write-up is from. */
  personKey: string
  person: string
  storeId: string
  store: string
  /** `YYYY-MM-DD` */
  day: string
  reason: string
  /** What happened, cut to one line's worth. */
  what: string
  step: string
  signed: boolean
}

type Named = { harriUserId: number | null; personName: string; crewMemberId: string | null }

const nameKey = (name: string) => name.trim().toLowerCase().replace(/\s+/g, " ")
/** A first and last name says who someone is. "Maria" on its own does not. */
export const isFullName = (name: string): boolean => nameKey(name).includes(" ")

/**
 * Who each row is about, one key per person. Harri's id when there is one. A
 * row added by hand goes by its full name, and joins the one Harri person who
 * has that name (someone added by hand first and synced later is one person).
 * Two people both saved as "Maria" stay two.
 */
export function personKeysOf(rows: readonly Named[]): string[] {
  const harri = new Map<string, Set<number>>()
  for (const r of rows) if (r.harriUserId !== null) harri.set(nameKey(r.personName), (harri.get(nameKey(r.personName)) ?? new Set()).add(r.harriUserId))
  return rows.map((r) => {
    if (r.harriUserId !== null) return `h${r.harriUserId}`
    if (!isFullName(r.personName)) return r.crewMemberId ? `c${r.crewMemberId}` : `n${nameKey(r.personName)}`
    const same = harri.get(nameKey(r.personName))
    return same?.size === 1 ? `h${[...same][0]}` : `n${nameKey(r.personName)}`
  })
}

export const fullName = (first: string | null, last: string | null): string =>
  [first?.trim(), last?.trim()].filter(Boolean).join(" ") || "No name"

/** The step after the highest one already given, or null once a final warning is on file. */
export function nextStep(steps: readonly string[]): WriteUpStep | null {
  if (steps.includes("final")) return null
  if (steps.includes("written")) return "final"
  if (steps.includes("verbal")) return "written"
  return "verbal"
}

/** How far back the page's headline looks. The list itself holds every write-up. */
export const WRITE_UP_DAYS = 90

export type WriteUpSummary = {
  sentence: string
  count: number
  before: number
  people: number
  unsigned: number
  reasons: Array<{ key: string; title: string; value: number }>
  /** People written up more than once in the window, most first. */
  repeat: Array<{ personKey: string; person: string; times: number; sub: string; latestId: string }>
}

const times = (n: number) => (n === 1 ? "once" : n === 2 ? "twice" : `${n} times`)

/** The figures over the last `WRITE_UP_DAYS` days. `rows` newest first. */
export function summarizeWriteUps(rows: readonly WriteUpRow[], today: string): WriteUpSummary {
  const from = addDays(today, -(WRITE_UP_DAYS - 1))
  const priorFrom = addDays(from, -WRITE_UP_DAYS)
  const now = rows.filter((r) => r.day >= from)
  const before = rows.filter((r) => r.day < from && r.day >= priorFrom).length
  const byPerson = new Map<string, WriteUpRow[]>()
  for (const r of now) byPerson.set(r.personKey, [...(byPerson.get(r.personKey) ?? []), r])
  const byReason = new Map<string, number>()
  for (const r of now) byReason.set(r.reason, (byReason.get(r.reason) ?? 0) + 1)

  const repeat = [...byPerson.values()]
    .filter((rs) => rs.length > 1)
    .sort((a, b) => b.length - a.length || b[0].day.localeCompare(a[0].day))
    .map((rs) => {
      const reasons = [...new Set(rs.map((r) => reasonLabel(r.reason)))]
      const why = reasons.length === 1 ? `${reasons[0]} each time` : reasons.join(", ").replace(/, ([^,]*)$/, " and $1")
      return {
        personKey: rs[0].personKey,
        person: rs[0].person,
        times: rs.length,
        sub: rs.some((r) => r.step === "final") ? `${why}. Has a final warning` : why,
        latestId: rs[0].id,
      }
    })

  const people = byPerson.size
  const unsigned = now.filter((r) => !r.signed).length
  let sentence: string
  if (now.length === 0) {
    sentence =
      rows.length === 0
        ? "Nobody has been written up yet."
        : `Nobody was written up in the last ${WRITE_UP_DAYS} days.`
  } else {
    sentence = `${people} ${people === 1 ? "person was" : "people were"} written up ${times(now.length)} in the last ${WRITE_UP_DAYS} days.`
    const top = repeat[0]
    if (top && people > 1 && (repeat[1]?.times ?? 0) < top.times) sentence += ` ${top.person} has the most, with ${top.times}.`
  }
  return {
    sentence,
    count: now.length,
    before,
    people,
    unsigned,
    reasons: [...byReason.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([key, value]) => ({ key, title: reasonLabel(key), value })),
    repeat,
  }
}

const ORDINAL = ["first", "second", "third", "fourth", "fifth", "sixth"]

/** The sentence over one write-up. `nth` counts from 1 across the person's record. */
export function writeUpSentence(w: { first: string; reason: string; day: string; nth: number; signed: boolean }): string {
  const what: Record<string, string> = {
    late: "was late",
    no_show: "did not show up",
    no_clock_out: "left without clocking out",
    missed_task: "missed a task",
    food_safety: "broke a food safety rule",
    behavior: "was written up for behavior",
    other: "was written up",
  }
  const ord = ORDINAL[w.nth - 1]
  return `${w.first} ${what[w.reason] ?? what.other} on ${w.day}. This is ${ord ? `their ${ord}` : `number ${w.nth}`}${ord ? " write-up" : " on their record"}, and it is ${w.signed ? "signed" : "not signed yet"}.`
}

/** The drawing box the signature pad and the saved picture share. */
export const SIGNATURE_BOX = { width: 600, height: 200 } as const
export const MAX_SIGNATURE_CHARS = 20_000
/** Only what the pad draws: move-to and line-to with plain whole numbers. */
export const SIGNATURE_PATH = /^M\d{1,3} \d{1,3}(?: ?[ML]\d{1,3} \d{1,3})+$/

/** Pen strokes to path data, rounded to whole units inside the box. */
export function strokesToPath(strokes: ReadonlyArray<ReadonlyArray<{ x: number; y: number }>>): string {
  const n = (v: number, max: number) => Math.max(0, Math.min(max, Math.round(v)))
  return strokes
    .filter((s) => s.length > 1)
    .map((s) => s.map((p, i) => `${i === 0 ? "M" : "L"}${n(p.x, SIGNATURE_BOX.width)} ${n(p.y, SIGNATURE_BOX.height)}`).join(" "))
    .join(" ")
}
