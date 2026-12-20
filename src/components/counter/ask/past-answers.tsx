"use client"

import { memo, useState, type ComponentType } from "react"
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

/** The list itself, once its code has arrived (by the preload or by a first open). */
let LoadedBody: ComponentType<PastAnswersProps> | null = null

const loadBody = () => import("./past-answers-body")

/**
 * Fetch the list's code ahead of the tap. The phone calls this once the page
 * is idle, so "Past answers" opens with its rows. Fetching alone is not
 * enough: a lazy component still shows its placeholder on its first render,
 * and React then holds a placeholder for about 300 ms before swapping it
 * (measured: rows at 310 ms with the code already in memory). So a list that
 * mounts after its code has arrived is drawn directly (see `PastAnswers`).
 */
export function preloadPastAnswers(): void {
  // Browser only, and only from here: the server must always render the lazy
  // wrapper, or its markup would differ from the browser's first render. The
  // caller runs this from an effect, so the page has hydrated by then.
  if (typeof window === "undefined") return
  void loadBody()
    .then((m) => {
      LoadedBody = m.PastAnswersBody
    })
    .catch(() => undefined)
}

const Body = dynamic(() => loadBody().then((m) => m.PastAnswersBody), {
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

/**
 * Memoised: on the desk this is the rail beside a streaming answer, and the
 * page re-renders once per streamed word. Every prop is a value or a callback
 * the page keeps stable, so the rail is skipped while the answer arrives.
 */
export const PastAnswers = memo(function PastAnswers(props: PastAnswersProps) {
  // Decided once per mount: switching between the lazy wrapper and the list
  // on a later render would remount it and drop the search box's focus.
  const [Component] = useState<ComponentType<PastAnswersProps>>(() => LoadedBody ?? Body)
  return <Component {...props} />
})
