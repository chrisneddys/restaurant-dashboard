"use client"

import { Section } from "@/components/counter"
import { loading } from "@/lib/counter/section-data"

/** The phone's ingredients loading boundary: the head and the first tab, as the client renders them. */
export default function MobileIngredientsLoading() {
  return (
    <>
      <Section bare title="Ingredients in a sentence" data={loading()}>
        {() => null}
      </Section>
      <Section bare title="Summary" data={loading()}>
        {() => null}
      </Section>
    </>
  )
}
