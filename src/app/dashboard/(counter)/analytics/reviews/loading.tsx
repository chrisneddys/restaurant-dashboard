"use client"

import { Section } from "@/components/counter"
import { loading } from "@/lib/counter/section-data"
import { MoneyPage } from "@/app/dashboard/(counter)/money-ui"
import { RecordHead } from "@/app/dashboard/(counter)/record-ui"

export default function Loading() {
  return (
    <MoneyPage>
      <RecordHead title="Reviews" sub="Last 30 days" />
      <Section bare title="Reviews" data={loading()}>
        {() => null}
      </Section>
    </MoneyPage>
  )
}
