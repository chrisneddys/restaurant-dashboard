"use client"

import { Section } from "@/components/counter"
import { loading } from "@/lib/counter/section-data"

/** Mirrors the real page: the same sections in the same order. */
export default function MobileVendorLoading() {
  return (
    <>
      <Section bare title="The figures" data={loading()}>
        {() => null}
      </Section>
      <Section bare title="Spend" data={loading()}>
        {() => null}
      </Section>
      <Section title="Their invoices" data={loading()}>
        {() => null}
      </Section>
      <Section title="Also sold by someone else" data={loading()}>
        {() => null}
      </Section>
    </>
  )
}
