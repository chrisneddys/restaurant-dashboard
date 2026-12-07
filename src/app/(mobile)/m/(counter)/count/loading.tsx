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
        <Section bare title="Bought against sold" data={loading()}>
          {() => null}
        </Section>
        <Section title="Item by item" data={loading()}>
          {() => null}
        </Section>
      </div>
    </>
  )
}
