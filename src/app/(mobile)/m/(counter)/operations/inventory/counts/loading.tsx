"use client"

import { Section } from "@/components/counter"
import { loading } from "@/lib/counter/section-data"
import { CountHead } from "@/app/dashboard/(counter)/count/count-ui"

/** Mirrors the real page: the same sections in the same order. */
export default function MobileCountsLoading() {
  return (
    <>
      <CountHead title="Past inventories" sub="Every inventory and what it found" />
      <Section bare title="The figures" data={loading()}>
        {() => null}
      </Section>
      <Section bare title="The inventory in progress" data={loading()}>
        {() => null}
      </Section>
      <Section title="Each inventory" data={loading()}>
        {() => null}
      </Section>
      <Section title="How missing is worked out" data={loading()}>
        {() => null}
      </Section>
    </>
  )
}
