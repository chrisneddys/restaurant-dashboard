"use client"

import { Section } from "@/components/counter"
import { loading } from "@/lib/counter/section-data"

/** Mirrors the real page: the same sections in the same order. */
export default function MobilePackagingLoading() {
  return (
    <>
      <h2 className="mtitle">Packaging</h2>
      <Section bare title="The figures" data={loading()}>
        {() => null}
      </Section>
      <Section title="Needed and bought" data={loading()}>
        {() => null}
      </Section>
      <Section title="What to check" data={loading()}>
        {() => null}
      </Section>
    </>
  )
}
