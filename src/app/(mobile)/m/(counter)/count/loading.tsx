"use client"

import { Section } from "@/components/counter"
import { CountHead } from "@/app/dashboard/(counter)/count/count-ui"
import { loading } from "@/lib/counter/section-data"

/** Mirrors the Summary: same sections, order and bare flags. */
export default function Loading() {
  return (
    <>
      <CountHead sub="Does what we bought match what we sold?" />
      <div className="cu-stack">
        <Section bare title="Bought versus sold" data={loading()}>
          {() => null}
        </Section>
        <Section title="Every item, biggest first" data={loading()}>
          {() => null}
        </Section>
      </div>
    </>
  )
}
