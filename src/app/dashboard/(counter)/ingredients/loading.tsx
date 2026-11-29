"use client"

import { Section } from "@/components/counter"
import { loading } from "@/lib/counter/section-data"

/** Mirrors the real page's head and first tab: same sections, order and bare flags. */
export default function IngredientsLoading() {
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
