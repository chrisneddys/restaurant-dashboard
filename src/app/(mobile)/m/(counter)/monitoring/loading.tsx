"use client"

import { Section } from "@/components/counter"
import { loading } from "@/lib/counter/section-data"

/** Mirrors the top of the real page's first tab: same sections and order. */
export default function MobileMonitoringLoading() {
  return (
    <>
      <Section bare title="Is everything running?" data={loading()}>
        {() => null}
      </Section>
      <Section title="Where your data comes from" data={loading()}>
        {() => null}
      </Section>
      <Section title="Is my data fresh?" data={loading()}>
        {() => null}
      </Section>
    </>
  )
}
