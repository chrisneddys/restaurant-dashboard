"use client"

import { Section } from "@/components/counter"
import { loading } from "@/lib/counter/section-data"
import { MoneyPage } from "@/app/dashboard/(counter)/money-ui"
import { RecordHead } from "@/app/dashboard/(counter)/record-ui"

export default function Loading() {
  return (
    <MoneyPage>
      <RecordHead title="Add-ons without a cost" sub="Last 30 days" leaf="Add-ons" />
      <Section bare title="Add-ons without a cost" data={loading()}>
        {() => null}
      </Section>
    </MoneyPage>
  )
}
