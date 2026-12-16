"use client"

import { Section } from "@/components/counter"
import { loading } from "@/lib/counter/section-data"

/** Agents' loading boundary: the head, then the first tab (Board). */
export default function Loading() {
  return (
    <>
      <Section bare title="Right now" data={loading()}>
        {() => null}
      </Section>
      <Section title="Dev team board" data={loading()}>
        {() => null}
      </Section>
    </>
  )
}
