"use client"

import { Section } from "@/components/counter"
import { CountHead } from "@/app/dashboard/(counter)/count/count-ui"
import { loading } from "@/lib/counter/section-data"

/** Mirrors the top of the real page: same sections, order and bare flags. */
export default function Loading() {
  return (
    <>
      <CountHead title="Sizes & list" sub="Loading" />
      <Section title="Sizes & list" data={loading()}>
        {() => null}
      </Section>
    </>
  )
}
