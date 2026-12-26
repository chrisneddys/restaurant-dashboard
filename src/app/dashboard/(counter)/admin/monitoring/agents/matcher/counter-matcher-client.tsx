"use client"

import dynamic from "next/dynamic"
import { IntentLink as Link } from "@/components/counter/shell/intent-link"
import { LoadingBlock, PageHead, Section, useCounterTransition, usePageChrome } from "@/components/counter"
import { PageTabs } from "@/components/counter/ui"
import {
  MatcherDiveBlock,
  MatcherHeadBlock,
  MatcherShelfBlock,
} from "@/components/counter/matcher/matcher-ui"
import type { SectionSources } from "@/lib/counter/adapters/types"
import type { MatcherSections } from "@/lib/counter/adapters/matcher"

const MatcherLeftoversBlock = dynamic(() => import("@/components/counter/matcher/matcher-leftovers").then((m) => m.MatcherLeftoversBlock), { loading: () => <LoadingBlock /> })

/**
 * The Matcher shelf, on the desk: the answer, then two tabs. "Shelf" is the
 * items and the deep dive into the one picked; "New products" counts the
 * unlinked lines that look like nothing the owner has, and the fees.
 */
export function CounterMatcherClient({ sections }: { sections: SectionSources<MatcherSections> }) {
  usePageChrome({
    leaf: "Matcher",
    askSuggestions: ["Which vendor is cheapest for can liners?", "What is the Matcher holding back?"],
  })
  const { pending } = useCounterTransition()

  return (
    <>
      <div className="mt-head">
        {/* The robot is an illustration, sized so the head does not move as it loads. */}
        <img className="mt-robot" src="/agents/matcher.webp" alt="The Matcher robot" width={60} height={93} />
        <PageHead title="Matcher" sub="Your items, with every vendor that sells you each one. Pick an item to see its prices, who is cheapest and what was linked." />
      </div>
      <p className="mt-back">
        <Link href="/dashboard/admin/monitoring/agents">← Agents</Link>
      </p>

      <Section bare title="Right now" data={sections.head} pending={pending}>
        {(h) => <MatcherHeadBlock head={h} />}
      </Section>

      <PageTabs
        label="Matcher views"
        tabs={[
          {
            key: "shelf",
            label: "Shelf",
            content: (
              <>
                <Section title="Your items" data={sections.shelf} pending={pending}>
                  {(s) => <MatcherShelfBlock shelf={s} />}
                </Section>
                <Section title="The item" data={sections.dive} pending={pending}>
                  {(d) => <MatcherDiveBlock dive={d} />}
                </Section>
              </>
            ),
          },
          {
            key: "new",
            label: "New products",
            content: (
              <Section title="Not like any item" data={sections.leftovers} pending={pending}>
                {(l) => <MatcherLeftoversBlock data={l} />}
              </Section>
            ),
          },
        ]}
      />
    </>
  )
}
