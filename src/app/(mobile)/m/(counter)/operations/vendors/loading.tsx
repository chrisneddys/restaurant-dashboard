"use client"

import { Section } from "@/components/counter"
import { loading } from "@/lib/counter/section-data"

/** Mirrors the real page: the same sections in the same order. */
export default function MobileVendorsLoading() {
  return (
    <>
      <h2 className="mtitle">Vendors</h2>
      <Section bare title="The figures" data={loading()}>
        {() => null}
      </Section>
      <Section title="Who you buy from" data={loading()}>
        {() => null}
      </Section>
      <Section title="Worth a call" data={loading()}>
        {() => null}
      </Section>
      <Section title="How their prices moved" data={loading()}>
        {() => null}
      </Section>
    </>
  )
}
