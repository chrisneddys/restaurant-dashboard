"use client"

import { Section } from "@/components/counter"
import { InvoicesHead } from "@/app/dashboard/(counter)/invoices/invoices-ui"
import { loading } from "@/lib/counter/section-data"

/** Mirrors the top of the real page: same sections, order and bare flags. */
export default function InvoicePricesLoading() {
  return (
    <>
      <InvoicesHead title="Price changes" sub="Loading" />
      <Section bare title="The figures" data={loading()}>
        {() => null}
      </Section>
      <Section title="Worth asking the vendor about" data={loading()}>
        {() => null}
      </Section>
      <Section title="What moved, by what it costs you" data={loading()}>
        {() => null}
      </Section>
      <Section title="The three biggest moves, by week" data={loading()}>
        {() => null}
      </Section>
    </>
  )
}
