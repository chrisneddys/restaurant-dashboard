"use client"

import { Section } from "@/components/counter"
import { loading } from "@/lib/counter/section-data"
import { CountHead } from "@/app/dashboard/(counter)/count/count-ui"

/** Stock counts' loading boundary — the three entries the client renders. */
export default function CountsLoading() {
  return (
    <>
      <CountHead title="Past inventories" sub="Loading" />
      <Section bare title="The figures" data={loading()}>
        {() => null}
      </Section>
      <Section title="Each inventory" data={loading()} pad={false}>
        {() => null}
      </Section>
      <Section title="Missing" data={loading()}>
        {() => null}
      </Section>
      <Section title="The inventory in progress" data={loading()}>
        {() => null}
      </Section>
    </>
  )
}
