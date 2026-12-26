"use client"

import { Section } from "@/components/counter"
import { loading } from "@/lib/counter/section-data"

/** The loading boundary `npm run tokens` asks for. This page only redirects, so there is nothing to sketch. */
export default function Loading() {
  return (
    <Section bare title="Past inventories" data={loading()}>
      {() => null}
    </Section>
  )
}
