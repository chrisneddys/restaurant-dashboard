"use client"

import { Section } from "@/components/counter"
import { loading } from "@/lib/counter/section-data"
import { ChecksHead } from "@/app/dashboard/(counter)/checks/checks-head"
import { EditorSkeleton } from "@/app/dashboard/(counter)/checks/checklists/skeleton"

/** The editor's own outline while the route loads, phone shape: the same head and boxes the page draws. */
export default function Loading() {
  return (
    <>
      <ChecksHead sub="What crew see, and when" />
      <Section title="Checklists" bare data={loading()} placeholder={<EditorSkeleton phone />}>
        {() => null}
      </Section>
    </>
  )
}
