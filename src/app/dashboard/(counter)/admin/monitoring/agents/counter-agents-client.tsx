"use client"

import { Lede, Note, PageHead, Section, Strip, SubNav, useCounterTransition, usePageChrome } from "@/components/counter"
import { AgentBuildingBlock, AgentFeed, AgentTeamList, AgentTimeline } from "@/components/counter/agents/agent-team-ui"
import { MONITORING_TABS } from "@/lib/counter/nav"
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
      <PageHead title="Agents" sub="The automatic checkers and fixer, at work">
        <SubNav items={MONITORING_TABS} label="Monitoring" />
      </PageHead>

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
