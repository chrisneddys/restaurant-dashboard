import { classify, guardSection, lazy, type StreamedSections } from "@/lib/counter/adapters/types"
import type { SectionData } from "@/lib/counter/section-data"
import { parseIsoDay } from "@/lib/counter/date-range"
import { loadCheckGrid } from "@/lib/checks/data"
import { shortStoreName } from "@/lib/checks/names"
import { summarizeTask, taskDayWords, taskHistory, type TaskDayState } from "@/lib/checks/task-history"
import { addDays, CHECK_KINDS, CHECK_LABEL, dayLabel, todayLA, type CheckKindName } from "@/lib/checks/time"
import { checkDayHref, personHref } from "@/lib/counter/links"

/** One check task over the last two weeks. One read of the grid every checks page reads, for one store. */

const DAYS = 14

const WORD: Record<TaskDayState, string> = { done: "Done", late: "Late", missed: "Missed", not_yet: "Not yet", off: "Off" }

export type CheckTaskData = {
  title: string
  storeId: string
  store: string
  check: string
  section: string
  night: boolean
  sentence: string
  done: number
  counted: number
  missed: number
  usual: string | null
  days: Array<{ day: string; weekday: string; date: string; label: string; word: string; tone: "bad" | "warn" | "off" | "ok"; sub: string; photo: boolean; href: string }>
  who: Array<{ name: string; times: number; href: string | null }>
}
export type CheckTaskSections = { task: SectionData<CheckTaskData> }

export function getCheckTaskSectionPromises(input: {
  accountId: string
  storeId: string | null
  kind: string | null
  item: string | null
  /** The day a link asked for: the two weeks end on it when it is older than the last two. */
  day: string | null
  now: Date
}): StreamedSections<CheckTaskSections> {
  return {
    task: lazy(() =>
      guardSection(
        classify(async () => {
          const kind = CHECK_KINDS.find((k) => k === input.kind) as CheckKindName | undefined
          if (!input.storeId || !kind || !input.item) return null
          const today = todayLA(input.now)
          const recent = addDays(today, -(DAYS - 1))
          const to = input.day !== null && parseIsoDay(input.day) !== null && input.day < recent ? input.day : today
          const [store] = await loadCheckGrid({
            accountId: input.accountId,
            storeIds: [input.storeId],
            fromDay: addDays(to, -(DAYS - 1)),
            toDay: to,
            now: input.now,
          })
          const h = store ? taskHistory(store, kind, input.item) : null
          if (!store || !h) return null
          const s = summarizeTask(h, kind)
          const until = to === today ? "" : ` These are the two weeks to ${dayLabel(to)}.`
          return {
            title: h.text,
            storeId: store.id,
            store: shortStoreName(store.name),
            check: CHECK_LABEL[kind].en,
            section: h.section,
            night: kind === "EVENING",
            sentence: `${s.sentence}${until}`,
            done: s.done,
            counted: s.counted,
            missed: s.missed,
            usual: s.usual,
            days: h.days.map((d) => {
              const label = dayLabel(d.day)
              return {
                day: d.day,
                weekday: label.slice(0, 3),
                date: String(Number(d.day.slice(8))),
                label,
                word: WORD[d.state],
                tone: d.state === "missed" ? ("bad" as const) : d.state === "late" ? ("warn" as const) : d.state === "done" ? ("ok" as const) : ("off" as const),
                sub: taskDayWords(d),
                photo: d.photo,
                href: checkDayHref({ storeId: store.id, day: d.day, kind }),
              }
            }),
            who: s.who.map((w) => ({ name: w.name, times: w.times, href: w.crewId ? personHref(w.crewId) : null })),
          }
        }, { retryAction: "checks.task", isEmpty: (d) => d === null, emptyReason: "gone" }) as Promise<SectionData<CheckTaskData>>,
        "checks.task",
      ),
    ),
  }
}
