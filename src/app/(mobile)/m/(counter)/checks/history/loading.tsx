"use client"

import { Section } from "@/components/counter"
import { loading } from "@/lib/counter/section-data"
import { ChecksHead } from "@/app/dashboard/(counter)/checks/checks-head"

/** Store checks' loading boundary: the tabs stay put while the panel loads. */
export default function Loading() {
  return (
    <>
      <ChecksHead sub="Loading" />
      <Section bare title="History" data={loading()}>
        {() => null}
      </Section>
    </>
  )
}
