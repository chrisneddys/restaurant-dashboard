"use client"

import { Section } from "@/components/counter"
import { loading } from "@/lib/counter/section-data"
import { CountHead } from "@/app/dashboard/(counter)/count/count-ui"

/** The phone's counts loading boundary — the three entries the client renders. */
export default function MobileCountsLoading() {
  return (
    <>
      <CountHead title="Past inventories" sub="Every inventory, open and finished." />
      <Section bare title="Past inventories" data={loading()}>
        {() => null}
      </Section>
      <Section bare title="The figures" data={loading()}>
        {() => null}
      </Section>
      <Section title="Each inventory" data={loading()}>
        {() => null}
      </Section>
    </>
  )
}
