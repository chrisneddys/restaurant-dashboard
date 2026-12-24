"use client"

import { IntentLink as Link } from "@/components/counter/shell/intent-link"
import { MStrip, Note, Section, useCounterTransition } from "@/components/counter"
import { PageTabs, Tabs } from "@/components/counter/ui"
import { monitoringBarItems } from "@/lib/counter/monitoring-words"
import { AgentBuildingBlock, AgentFeed, AgentTeamList } from "@/components/counter/agents/agent-team-ui"
import { AgentBoard } from "@/components/counter/agents/agent-board-ui"
import type { SectionSources } from "@/lib/counter/adapters/types"
import type { AgentsSections } from "@/lib/counter/adapters/agents"

/**
 * Agents, on a phone: the same three tabs as the desk (Board, Team,
 * Activity). The board's columns scroll sideways one at a time; the 30-day
 * chart stays on the desk. The Matcher link sits beside the title, as on the
 * desk, so it is there even when "Right now" fails to load.
 */
export function CounterPhoneAgentsClient({ sections }: { sections: SectionSources<AgentsSections> }) {
  const { pending } = useCounterTransition()

  return (
    <>
      <div>
        <div className="ag-phone-head">
          <h2 className="mtitle">Monitoring</h2>
          <Link className="ag-matcher-link" href="/m/monitoring/agents/matcher">
            Matcher
          </Link>
        </div>
        <Tabs label="Monitoring views" active="agents" items={monitoringBarItems("/m/monitoring")} />
        <Section bare title="Right now" data={sections.head} pending={pending}>
          {(h) => (
            <>
              <p className="msub">{h.answer}</p>
              <MStrip cells={h.cells} />
              <Note>{h.fresh}</Note>
            </>
          )}
        </Section>
      </div>

      <PageTabs
        label="Agents views"
        tabs={[
          {
            key: "board",
            label: "Board",
            content: (
              <Section title="Dev team board" meta={(b) => `${b.waitingOnYou} waiting on you`} data={sections.board} pending={pending}>
                {(b) => <AgentBoard data={b} />}
              </Section>
            ),
          },
          {
            key: "team",
            label: "Team",
            content: (
              <>
                <Section title="The dashboard, floor by floor" data={sections.building} pending={pending}>
                  {(b) => <AgentBuildingBlock data={b} />}
                </Section>
                <Section title="The team" data={sections.team} pending={pending}>
                  {(t) => <AgentTeamList data={t} />}
                </Section>
              </>
            ),
          },
          {
            key: "activity",
            label: "Activity",
            content: (
              <Section title="Live feed" data={sections.feed} pending={pending}>
                {(f) => <AgentFeed data={f} />}
              </Section>
            ),
          },
        ]}
      />
    </>
  )
}
