"use client"

import { Section } from "@/components/counter"
import { ChecksHead } from "@/app/dashboard/(counter)/checks/checks-head"
import { BoardSkeleton } from "@/app/dashboard/(counter)/checks/today/skeleton"
import { loading } from "@/lib/counter/section-data"

/** Mirrors the real page: its head, then the board's shape. */
export default function Loading() {
  return (
    <>
      <ChecksHead />
      <Section bare title="Store checks" data={loading()} placeholder={<BoardSkeleton phone />}>
        {() => null}
      </Section>
    </>
  )
}
