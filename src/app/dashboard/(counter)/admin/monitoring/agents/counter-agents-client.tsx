"use client"

import { Lede, Note, PageHead, Section, Strip, useCounterTransition, usePageChrome } from "@/components/counter"
import { Tabs } from "@/components/counter/ui"
import { AgentBuildingBlock, AgentFeed, AgentTeamList, AgentTimeline } from "@/components/counter/agents/agent-team-ui"
import { monitoringBarItems } from "@/lib/counter/monitoring-words"
import type { SectionSources } from "@/lib/counter/adapters/types"
import type { AgentsSections } from "@/lib/counter/adapters/agents"

/**
 * Agents — the four scheduled agents at work: what they found, what they
 * fixed, and which part of the dashboard each is checking now.
 */
export function CounterAgentsClient({ sections }: { sections: SectionSources<AgentsSections> }) {
  usePageChrome({ leaf: "Agents", askSuggestions: ["What did the agents find this week?", "What is waiting for my yes?"] })
  const { pending } = useCounterTransition()

  return (
    <>
      <PageHead title="Monitoring" sub="The agent team: the automatic checkers and fixer, at work" />
      <Tabs label="Monitoring views" active="agents" items={monitoringBarItems("/dashboard/admin/monitoring")} />

      <Section bare title="Right now" data={sections.head} pending={pending}>
        {(h) => (
          <>
            <Lede>{h.answer}</Lede>
            <Strip cells={h.cells} />
            <Note flush>{h.fresh}</Note>
          </>
        )}
      </Section>

      <div className="ag-grid">
        <Section title="The dashboard, floor by floor" data={sections.building} pending={pending} pad={false}>
          {(b) => <AgentBuildingBlock data={b} />}
        </Section>
        <Section title="The team" data={sections.team} pending={pending}>
          {(t) => <AgentTeamList data={t} />}
        </Section>
        <Section title="Live feed" data={sections.feed} pending={pending}>
          {(f) => <AgentFeed data={f} />}
        </Section>
      </div>

      <Section title="Last 30 days" meta={(t) => t.meta} data={sections.timeline} pending={pending}>
        {(t) => <AgentTimeline data={t} />}
      </Section>
    </>
  )
}
