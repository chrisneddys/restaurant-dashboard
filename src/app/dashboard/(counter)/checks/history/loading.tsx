"use client"

import { Section } from "@/components/counter"
import { loading } from "@/lib/counter/section-data"
import { ChecksHead } from "../checks-head"
import { HistorySkeleton } from "./skeleton"

/** Store checks, History while it loads: the same outline the page fills in. */
export default function Loading() {
  return (
    <>
      <ChecksHead sub="Every check, any day" />
      <Section bare title="History" data={loading()} placeholder={<HistorySkeleton />}>
        {() => null}
      </Section>
    </>
  )
}
