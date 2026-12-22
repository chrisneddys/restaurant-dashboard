"use client"

import { Section } from "@/components/counter"
import { InvoicesHead } from "@/app/dashboard/(counter)/invoices/invoices-ui"
import { loading } from "@/lib/counter/section-data"

/** Mirrors the top of the real page: same sections, order and bare flags. */
export default function AllInvoicesLoading() {
  return (
    <>
      <InvoicesHead title="All invoices" sub="Loading" />
      <Section bare title="Invoices" data={loading()}>
        {() => null}
      </Section>
    </>
  )
}
