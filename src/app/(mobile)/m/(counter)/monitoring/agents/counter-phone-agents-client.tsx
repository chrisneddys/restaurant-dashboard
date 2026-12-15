"use client"

import { MStrip, Note, Section, useCounterTransition } from "@/components/counter"
import { Tabs } from "@/components/counter/ui"
import { monitoringBarItems } from "@/lib/counter/monitoring-words"
import { AgentBuildingBlock, AgentFeed, AgentTeamList } from "@/components/counter/agents/agent-team-ui"
import type { SectionSources } from "@/lib/counter/adapters/types"
import type { AgentsSections } from "@/lib/counter/adapters/agents"

/** Agents, on a phone: numbers, building, feed, then the team. The 30-day chart stays on the desk. */
export function CounterPhoneAgentsClient({ sections }: { sections: SectionSources<AgentsSections> }) {
  const { pending } = useCounterTransition()

  return (
    <>
      <div>
        <h2 className="mtitle">Monitoring</h2>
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

      <Section title="The dashboard, floor by floor" data={sections.building} pending={pending}>
        {(b) => <AgentBuildingBlock data={b} />}
      </Section>

      <Section title="Live feed" data={sections.feed} pending={pending}>
        {(f) => <AgentFeed data={f} />}
      </Section>

      <Section title="The team" data={sections.team} pending={pending}>
        {(t) => <AgentTeamList data={t} />}
      </Section>
    </>
  )
}
