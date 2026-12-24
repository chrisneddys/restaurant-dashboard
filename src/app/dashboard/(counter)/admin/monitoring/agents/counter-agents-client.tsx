"use client"

import { IntentLink as Link } from "@/components/counter/shell/intent-link"
import { Lede, Note, PageHead, Section, Strip, useCounterTransition, usePageChrome } from "@/components/counter"
import { PageTabs, Tabs } from "@/components/counter/ui"
import { AgentBuildingBlock, AgentFeed, AgentTeamList, AgentTimeline } from "@/components/counter/agents/agent-team-ui"
import { AgentBoard } from "@/components/counter/agents/agent-board-ui"
import { monitoringBarItems } from "@/lib/counter/monitoring-words"
import type { SectionSources } from "@/lib/counter/adapters/types"
import type { AgentsSections } from "@/lib/counter/adapters/agents"

/**
 * Agents — the four scheduled agents at work, as a dev team would see it:
 * Board (tickets in columns, each linked to its fix), Team (the building and
 * who is working) and Activity (the feed and the last 30 days). The Matcher
 * is its own page, linked from the head.
 */
export function CounterAgentsClient({ sections }: { sections: SectionSources<AgentsSections> }) {
  usePageChrome({ leaf: "Agents", askSuggestions: ["What did the agents find this week?", "What is waiting for my yes?"] })
  const { pending } = useCounterTransition()

  return (
    <>
      <PageHead title="Monitoring" sub="The agent team: the automatic checkers and fixer, at work">
        <Link className="ag-matcher-link" href="/dashboard/admin/monitoring/agents/matcher">
          Matcher
        </Link>
      </PageHead>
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

      <PageTabs
        label="Agents views"
        tabs={[
          {
            key: "board",
            label: "Board",
            content: (
              <Section title="Dev team board" meta={(b) => `${b.tickets.length} tickets · ${b.waitingOnYou} waiting on you`} data={sections.board} pending={pending}>
                {(b) => <AgentBoard data={b} />}
              </Section>
            ),
          },
          {
            key: "team",
            label: "Team",
            content: (
              <div className="ag-grid ag-grid--two">
                <Section title="The dashboard, floor by floor" data={sections.building} pending={pending} pad={false}>
                  {(b) => <AgentBuildingBlock data={b} />}
                </Section>
                <Section title="The team" data={sections.team} pending={pending}>
                  {(t) => <AgentTeamList data={t} />}
                </Section>
              </div>
            ),
          },
          {
            key: "activity",
            label: "Activity",
            content: (
              <>
                <Section title="Live feed" data={sections.feed} pending={pending}>
                  {(f) => <AgentFeed data={f} />}
                </Section>
                <Section title="Last 30 days" meta={(t) => t.meta} data={sections.timeline} pending={pending}>
                  {(t) => <AgentTimeline data={t} />}
                </Section>
              </>
            ),
          },
        ]}
      />
    </>
  )
}
