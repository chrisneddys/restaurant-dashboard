"use client"

import { Section } from "@/components/counter"
import { loading } from "@/lib/counter/section-data"
import { ChecksHead } from "@/app/dashboard/(counter)/checks/checks-head"
import { LinksSkeleton } from "@/app/dashboard/(counter)/checks/posters/links-skeleton"

/** Store checks' loading boundary: the tabs stay put while the posters load. */
export default function Loading() {
  return (
    <>
      <ChecksHead sub="" />
      <Section bare title="Links & email" data={loading()} placeholder={<LinksSkeleton />}>
        {() => null}
      </Section>
    </>
  )
}
