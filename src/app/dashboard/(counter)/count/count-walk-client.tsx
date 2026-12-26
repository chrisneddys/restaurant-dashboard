"use client"

import { Section, useCounterTransition } from "@/components/counter"
import type { SectionSources } from "@/lib/counter/adapters/types"
import type { WalkSections } from "@/lib/counter/adapters/count"
import { InvHead } from "./kit/inv-head"
import { OwnerCount } from "./owner-count"

/** Inventory — the count, on the desk at /dashboard/count/walk. The phone renders the same walk at /m/count/walk. */
export function CountWalkClient({ sections }: { sections: SectionSources<WalkSections> }) {
  const { pending } = useCounterTransition()
  return (
    <>
      <InvHead />
      <Section keep bare title="Inventory" data={sections.walk} pending={pending}>
        {(d) => (d ? <OwnerCount key={d.store.id} data={d} base="/dashboard/count" /> : null)}
      </Section>
    </>
  )
}
