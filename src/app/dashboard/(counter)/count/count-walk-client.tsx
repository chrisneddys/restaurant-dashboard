"use client"

import { Section, useCounterTransition, usePageChrome } from "@/components/counter"
import type { SectionSources } from "@/lib/counter/adapters/types"
import type { WalkSections } from "@/lib/counter/adapters/count"
import { CountHead } from "./count-ui"
import { OwnerCount } from "./owner-count"

/** Inventory — the count, on the desk at /dashboard/count/walk. The phone renders the same walk at /m/count/walk. */
export function CountWalkClient({ sections }: { sections: SectionSources<WalkSections> }) {
  usePageChrome({ leaf: "Inventory" })
  const { pending } = useCounterTransition()
  return (
    <>
      <CountHead title="Inventory" sub="One item at a time, in cases, bags and trays. Each item saves as you go." />
      <Section bare title="Inventory" data={sections.walk} pending={pending}>
        {(d) => (d ? <OwnerCount key={d.store.id} data={d} base="/dashboard/count" /> : null)}
      </Section>
    </>
  )
}
