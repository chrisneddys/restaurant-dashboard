"use client"

import { Section } from "@/components/counter"
import { loading } from "@/lib/counter/section-data"
import { ChecksHead } from "@/app/dashboard/(counter)/checks/checks-head"
import { CrewSkeleton } from "@/app/dashboard/(counter)/checks/crew/crew-skeleton"

/** Store checks' loading boundary: the tabs stay put while the list loads. */
export default function Loading() {
  return (
    <>
      <ChecksHead sub="" />
      <Section bare title="Crew & PINs" data={loading()} placeholder={<CrewSkeleton />}>
        {() => null}
      </Section>
    </>
  )
}
