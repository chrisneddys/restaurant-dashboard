"use client"

import { Section, useCounterTransition } from "@/components/counter"
import type { SectionSources } from "@/lib/counter/adapters/types"
import type { WalkSections } from "@/lib/counter/adapters/count"
import { InvHead } from "@/app/dashboard/(counter)/count/kit/inv-head"
import { OwnerCount } from "@/app/dashboard/(counter)/count/owner-count"

/** The weekly count on a phone, at /m/count/walk: the same walk as the desk, under the same Inventory tabs. */
export function PhoneCountClient({ sections }: { sections: SectionSources<WalkSections> }) {
  const { pending } = useCounterTransition()
  return (
    <>
      <InvHead />
      <Section keep bare title="Inventory" data={sections.walk} pending={pending}>
        {(d) =>
          d ? <OwnerCount key={d.store.id} data={d} base="/m/count" /> : null
        }
      </Section>
    </>
  )
}
