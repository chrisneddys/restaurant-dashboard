import { classify, guardSection, lazy, type StreamedSections } from "@/lib/counter/adapters/types"
import type { SectionData } from "@/lib/counter/section-data"
import { parseIsoDay } from "@/lib/counter/date-range"
import { loadReport } from "@/lib/checks/report-load"
import { TASK_DAYS, taskKey, taskView, type TaskView } from "@/lib/checks/report-view"
import { addDays, CHECK_KINDS, dayLabel, todayLA, type CheckKindName } from "@/lib/checks/time"

/**
 * One check task over two weeks, for links from other pages. The same read
 * and the same panel as the Checks report, for one store and one check.
 */

export type CheckTaskData = {
  task: TaskView
  /** "Sun Nov 8" when the two weeks end on an older day a link asked for. */
  until: string | null
}
export type CheckTaskSections = { task: SectionData<CheckTaskData> }

export function getCheckTaskSectionPromises(input: {
  accountId: string
  storeId: string | null
  kind: string | null
  item: string | null
  /** The day a link asked for: the two weeks end on it when it is older than the last two, and it opens picked. */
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
          const asked = input.day !== null && parseIsoDay(input.day) !== null ? input.day : null
          const to = asked !== null && asked < addDays(today, -(TASK_DAYS - 1)) ? asked : today
          // One day more when it ends today, for the hours today's check is still open.
          const { payload, find } = await loadReport({ accountId: input.accountId, storeIds: [input.storeId], kind, to, days: to === today ? TASK_DAYS + 1 : TASK_DAYS, priorDays: 0, now: input.now })
          const at = find(input.storeId, kind, input.item)
          const task = at === null ? null : taskView(payload, taskKey(payload, at), null)
          if (!task) return null
          const open = task.days.find((d) => d.day === asked)?.day ?? task.open
          return { task: { ...task, open }, until: to === today ? null : dayLabel(to) }
        }, { retryAction: "checks.task", isEmpty: (d) => d === null, emptyReason: "gone" }) as Promise<SectionData<CheckTaskData>>,
        "checks.task",
      ),
    ),
  }
}
