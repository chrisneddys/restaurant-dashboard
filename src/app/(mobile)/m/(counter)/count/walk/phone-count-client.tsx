"use client"

import { Section, useCounterTransition } from "@/components/counter"
import type { SectionSources } from "@/lib/counter/adapters/types"
import type { WalkSections } from "@/lib/counter/adapters/count"
import { CountHead } from "@/app/dashboard/(counter)/count/count-ui"
import { OwnerCount } from "@/app/dashboard/(counter)/count/owner-count"

/** The weekly count on a phone, at /m/count/walk: the same walk as the desk, under the same Inventory tabs. */
export function PhoneCountClient({ sections }: { sections: SectionSources<WalkSections> }) {
  const { pending } = useCounterTransition()
  return (
    <>
      <CountHead title="Count" sub="One item at a time, in cases, bags and trays. Each item saves as you go." />
      <Section bare title="Count" data={sections.walk} pending={pending}>
        {(d) =>
          d ? (
            <div style={{ display: "grid", gap: 12 }}>
              <OwnerCount key={d.store.id} data={d} base="/m/count" />
            </div>
          ) : null
        }
      </Section>
    </>
  )
}
