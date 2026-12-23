"use client"

import dynamic from "next/dynamic"
import { CneMark } from "@/components/counter/brand/cne-mark"

export interface AskHomeProps {
  params: URLSearchParams
  storeName: string | null
  today: Date
  suggestions: readonly string[]
}

/**
 * THE HOMEPAGE'S OWN ASK BOX (owner's pick, 2026-12-22): near the top of
 * Overview, and the answer opens right under it, pushing the tabs down. Nothing
 * dims and nothing covers the page.
 *
 * The live box brings the AI SDK with it, so it loads after the page. Until
 * then the same box is drawn still, at the same size, so nothing moves.
 */
const Body = dynamic(() => import("./ask-home-body").then((m) => m.AskHomeBody), {
  ssr: false,
  loading: () => (
    <>
      <div className="ath-dock" aria-hidden="true">
        <div className="composer">
          <span className="csr">
            <CneMark height={24} ai />
            <span className="ph">Ask anything</span>
          </span>
        </div>
      </div>
      <div className="ath-chips askhome__ph" aria-hidden="true" />
    </>
  ),
})

export function AskHome(props: AskHomeProps) {
  return (
    <section className="askhome" aria-label="Ask CNE AI">
      <Body {...props} />
    </section>
  )
}
