"use client"

import { Section } from "@/components/counter"
import { loading } from "@/lib/counter/section-data"
import { MoneyPage } from "@/app/dashboard/(counter)/money-ui"
import { RecordHead } from "@/app/dashboard/(counter)/record-ui"

export default function Loading() {
  return (
    <MoneyPage>
      <RecordHead title="Write someone up" sub="Only owners can see write-ups" />
      <Section bare title="The write-up" data={loading()}>
        {() => null}
      </Section>
    </MoneyPage>
  )
}
