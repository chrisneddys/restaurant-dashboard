"use client"

import { Section } from "@/components/counter"
import type { SectionSources } from "@/lib/counter/adapters/types"
import type { CheckTaskSections } from "@/lib/counter/adapters/check-task"
import { MoneyPage } from "@/app/dashboard/(counter)/money-ui"
import { RecordHead } from "@/app/dashboard/(counter)/record-ui"
import { TaskPanel } from "../report/task-panel"

/** One task on its own, for links from other pages: the Checks report's panel under the task's name. */
export function CheckTaskClient({ sections }: { sections: SectionSources<CheckTaskSections> }) {
  return (
    <MoneyPage>
      <Section bare keep title="This task" data={sections.task}>
        {({ task, until }) => (
          <div className="lk-page">
            <RecordHead title={task.title} sub={`${task.store}, ${task.k === 1 ? "Night" : "Morning"} check${task.section ? `, ${task.section}` : ""}${until ? `. The two weeks to ${until}` : ""}`} leaf="Task" />
            <div className="ckr-card">
              <TaskPanel task={task} titled={false} />
            </div>
          </div>
        )}
      </Section>
    </MoneyPage>
  )
}
