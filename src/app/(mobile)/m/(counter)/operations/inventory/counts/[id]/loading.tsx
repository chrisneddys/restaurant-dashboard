"use client"

import { Section } from "@/components/counter"
import { loading } from "@/lib/counter/section-data"

/** Mirrors the real page: the same sections in the same order. */
export default function MobileCountSessionLoading() {
  return (
    <>
      <Section bare title="The figures" data={loading()}>
        {() => null}
      </Section>
      <Section title="Entering the inventory" data={loading()}>
        {() => null}
      </Section>
      <Section title="What was entered" data={loading()}>
        {() => null}
      </Section>
      <Section title="What to do" data={loading()}>
        {() => null}
      </Section>
      <Section title="How short or over is worked out" data={loading()}>
        {() => null}
      </Section>
    </>
  )
}
