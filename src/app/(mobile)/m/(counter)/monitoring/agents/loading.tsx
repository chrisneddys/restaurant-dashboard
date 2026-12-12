"use client"

import { Section } from "@/components/counter"
import { loading } from "@/lib/counter/section-data"

/** Mirrors the top of the real page: same sections, order and bare flags. */
export default function Loading() {
  return (
    <>
      <Section bare title="Right now" data={loading()}>
        {() => null}
      </Section>
      <Section title="The dashboard, floor by floor" data={loading()}>
        {() => null}
      </Section>
      <Section title="Live feed" data={loading()}>
        {() => null}
      </Section>
      <Section title="The team" data={loading()}>
        {() => null}
      </Section>
    </>
  )
}
