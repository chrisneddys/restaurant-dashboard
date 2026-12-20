"use client"

import dynamic from "next/dynamic"
import type { AskConversation } from "@/lib/counter/adapters/ask"
import type { SectionSource } from "@/lib/counter/section-data"

/**
 * "Past answers" — the history list (mock-up C4A5), as a lazy wrapper.
 *
 * The list, its search and its grouping live in `past-answers-body.tsx` and
 * load with `next/dynamic`: on the phone nobody sees them until the search
 * glyph is tapped, so they stay out of the Ask route's first JavaScript. The
 * loading block holds the same rows' height.
 */
export interface PastAnswersProps {
  data: SectionSource<AskConversation[]>
  query: string
  onQuery: (next: string) => void
  today: Date
  currentId: string | null
  onOpen: (id: string) => void
  onDeleteAll?: () => Promise<string | null>
}

const Body = dynamic(() => import("./past-answers-body").then((m) => m.PastAnswersBody), {
  loading: () => (
    <div className="ath-past" aria-busy="true">
      <div className="ath-search is-ph" />
      <div className="ath-pgroup">
        {[0, 1, 2, 3].map((i) => (
          <div className="ath-prow is-ph" key={i}>
            <span className="ath-prow__t">
              <i />
              <i />
            </span>
          </div>
        ))}
      </div>
    </div>
  ),
})

export function PastAnswers(props: PastAnswersProps) {
  return <Body {...props} />
}
