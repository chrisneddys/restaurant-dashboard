"use client"

import { Mic } from "lucide-react"
import { wantAsk } from "@/lib/counter/ask-wanted"
import { CneMark } from "../brand/cne-mark"

/**
 * The ask bar at the foot of every desk page, at rest. Pressing it (or ⌘K)
 * opens the Ask panel, which grows up out of the same spot (`AskSurface`). The
 * Ask page has its own box there, so it draws none.
 *
 * The panel listens for `data-askabout` on the document. Its code arrives after
 * the page, so each press is also left where the panel looks when it lands.
 */
export function AskPill() {
  return (
    <div className="askpill">
      <button className="askpill__main" type="button" data-askabout="" aria-label="Ask CNE AI" onClick={() => wantAsk({ question: "", voice: false })}>
        <CneMark height={24} ai />
        <span className="askpill__ph">Ask anything about your stores</span>
        <kbd>⌘K</kbd>
      </button>
      <button className="ath-ib" type="button" data-askabout="" data-askvoice="" aria-label="Ask by voice" onClick={() => wantAsk({ question: "", voice: true })}>
        <Mic aria-hidden="true" />
      </button>
    </div>
  )
}
