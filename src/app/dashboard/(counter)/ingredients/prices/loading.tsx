"use client"

import { Section } from "@/components/counter"
import { loading } from "@/lib/counter/section-data"

/** The price monitor's loading boundary. */
export default function Loading() {
  return (
    <>
      <Section bare title="The figures" data={loading()}>
        {() => null}
      </Section>
      <Section title="What each move costs you" data={loading()}>
        {() => null}
      </Section>
      <Section title="The three biggest, week by week" data={loading()}>
        {() => null}
      </Section>
    </>
  )
}
