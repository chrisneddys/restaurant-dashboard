"use client"

import { Section } from "@/components/counter"
import { loading } from "@/lib/counter/section-data"

/** Mirrors the top of the real page: the head, then the first tab (Board). */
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
