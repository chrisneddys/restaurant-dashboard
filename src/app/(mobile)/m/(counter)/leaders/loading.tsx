"use client"

import { PageHead, Section } from "@/components/counter"
import { loading } from "@/lib/counter/section-data"

/** Leaders' loading boundary: the head and the board's frame hold their place. */
export default function Loading() {
  return (
    <>
      <PageHead title="Leaders" sub="Who runs each store, and how they're doing" />
      <Section title="Who runs each store" data={loading()}>
        {() => null}
      </Section>
    </>
  )
}
