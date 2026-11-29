"use client"

import { Section } from "@/components/counter"
import { loading } from "@/lib/counter/section-data"

/** Mirrors the top of the real page's first tab: same sections and order. */
export default function Loading() {
  return (
    <>
      <Section bare title="Is anything close to a limit?" data={loading()}>
        {() => null}
      </Section>
      <Section title="Where today's load goes" data={loading()}>
        {() => null}
      </Section>
      <div className="us-pair">
        <Section title="Closest to a limit" data={loading()}>
          {() => null}
        </Section>
        <Section title="Today, hour by hour" data={loading()}>
          {() => null}
        </Section>
      </div>
    </>
  )
}
