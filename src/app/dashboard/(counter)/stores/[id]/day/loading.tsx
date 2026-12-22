"use client"

import { Section } from "@/components/counter"
import { loading } from "@/lib/counter/section-data"
import { MoneyPage } from "@/app/dashboard/(counter)/money-ui"
import { RecordHead } from "@/app/dashboard/(counter)/record-ui"

export default function Loading() {
  return (
    <MoneyPage>
      <RecordHead title="Store" sub="Loading the day" />
      <Section bare title="The day in a sentence" data={loading()}>
        {() => null}
      </Section>
    </MoneyPage>
  )
}
