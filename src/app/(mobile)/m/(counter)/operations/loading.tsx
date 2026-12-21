"use client"

import { Section } from "@/components/counter"
import { loading } from "@/lib/counter/section-data"

/** Mirrors the real page: the same sections in the same order. */
export default function MobileOperationsLoading() {
  return (
    <>
      <h2 className="mtitle">Operations</h2>
      <Section bare title="The figures" data={loading()}>
        {() => null}
      </Section>
      <Section title="Needs you" data={loading()}>
        {() => null}
      </Section>
      <Section title="The areas" data={loading()}>
        {() => null}
      </Section>
    </>
  )
}
