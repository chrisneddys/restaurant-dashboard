"use client"

import { Section } from "@/components/counter"
import { InvoicesHead } from "@/app/dashboard/(counter)/invoices/invoices-ui"
import { loading } from "@/lib/counter/section-data"

/** Mirrors the top of the real page: the first tab's sections, same order and bare flags. */
export default function InvoicesLoading() {
  return (
    <>
      <InvoicesHead sub="Loading" />
      <Section bare title="This week" data={loading()}>
        {() => null}
      </Section>
      <Section title="Needs you" data={loading()}>
        {() => null}
      </Section>
      <Section title="What came in" data={loading()}>
        {() => null}
      </Section>
    </>
  )
}
