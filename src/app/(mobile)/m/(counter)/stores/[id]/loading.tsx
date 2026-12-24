"use client"

import { Section } from "@/components/counter"
import { loading } from "@/lib/counter/section-data"

/** Mirrors the top of the real page: same sections, order and bare flags. */
export default function Loading() {
  return (
    <>
      <Section bare title="The figures" data={loading()}>
        {() => null}
      </Section>
      <Section title="Monthly costs" data={loading()}>
        {() => null}
      </Section>
      <Section title="Other fixed costs" data={loading()}>
        {() => null}
      </Section>
      <Section bare title="Edit" data={loading()}>
        {() => null}
      </Section>
    </>
  )
}
