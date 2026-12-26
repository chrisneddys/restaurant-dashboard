"use client"

import dynamic from "next/dynamic"
import { IntentLink as Link } from "@/components/counter/shell/intent-link"
import { LoadingBlock, Section, useCounterTransition } from "@/components/counter"
import { PageTabs } from "@/components/counter/ui"
import {
  MatcherDiveBlock,
  MatcherHeadBlock,
  MatcherShelfBlock,
} from "@/components/counter/matcher/matcher-ui"
import type { SectionSources } from "@/lib/counter/adapters/types"
import type { MatcherSections } from "@/lib/counter/adapters/matcher"

const MatcherLeftoversBlock = dynamic(() => import("@/components/counter/matcher/matcher-leftovers").then((m) => m.MatcherLeftoversBlock), { loading: () => <LoadingBlock /> })

/** The Matcher shelf, on a phone: the same answer and tabs as the desk, stacked. */
export function CounterPhoneMatcherClient({ sections }: { sections: SectionSources<MatcherSections> }) {
  const { pending } = useCounterTransition()

  return (
    <>
      <div className="mt-head">
        <img className="mt-robot" src="/agents/matcher.webp" alt="The Matcher robot" width={44} height={68} />
        <div>
          <h2 className="mtitle">Matcher</h2>
          <p className="mt-back">
            <Link href="/m/monitoring/agents">← Agents</Link>
          </p>
        </div>
      </div>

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
                  {(d) => <MatcherDiveBlock dive={d} phone />}
                </Section>
              </>
            ),
          },
          {
            key: "new",
            label: "New products",
            content: (
              <Section title="Not like any item" data={sections.leftovers} pending={pending}>
                {(l) => <MatcherLeftoversBlock data={l} phone />}
              </Section>
            ),
          },
        ]}
      />
    </>
  )
}
