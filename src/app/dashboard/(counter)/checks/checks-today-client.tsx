"use client"

import { Section, useCounterTransition, usePageChrome } from "@/components/counter"
import type { SectionSources } from "@/lib/counter/adapters/types"
import type { TodaySections } from "@/lib/counter/adapters/checks"
import { ChecksHead } from "./checks-head"
import { ChecksBoard } from "./today/checks-board"
import { BoardSkeleton } from "./today/skeleton"

/**
 * Store checks — Today, on the desk and on a phone (`phone`). The board itself
 * is `today/checks-board.tsx`. `keep`: a refresh with new ticks must not
 * remount it, or a half-written message and the scroll would go.
 */
export function ChecksTodayClient({ sections, phone = false }: { sections: SectionSources<TodaySections>; phone?: boolean }) {
  usePageChrome({
    leaf: "Store checks",
    askSuggestions: ["Which store misses the most checks?", "Who did last night's check?"],
  })
  const { pending } = useCounterTransition()
  return (
    <>
      <ChecksHead />
      <Section bare keep title="Store checks" data={sections.today} pending={pending} placeholder={<BoardSkeleton phone={phone} />}>
        {(d) => <ChecksBoard data={d} phone={phone} />}
      </Section>
    </>
  )
}
