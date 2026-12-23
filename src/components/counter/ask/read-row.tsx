"use client"

import { useState } from "react"
import { labelFor } from "@/components/chat/tool-labels"
import type { ToolRead } from "@/lib/counter/ask-state"
import type { AskTurnMeta } from "@/lib/counter/ask-meta"
import { threadClock } from "@/lib/counter/thread-groups"

/**
 * THE READ ROW, AND THE DRAWER UNDER IT — an answer names what it read, and
 * the reader can check it in place.
 *
 * The field settled on three depths of provenance: a chip for the skimmer, a
 * preview for the curious, the full list for the auditor. The Ask page had
 * the first (tool names in `.srcs`) and hid the third behind a dotted
 * "Read 4 sources" toggle in the footer, which opened an absolutely
 * positioned panel over the thumbs. This puts all three where the reader's
 * eye already is:
 *
 *   Read  [✓ Otter sales · as of 06:12] [✓ Invoices · as of 06:12] [✓ Harri · ● as of 04:40]
 *   › How I got here
 *
 * The check means what it says: every source is one of the curated loaders
 * in `src/lib/chat/tools/`, never free-form SQL, so a chip can say *verified*
 * and mean it. The clock is the source's own sync stamp (`TOOL_AS_OF`); the
 * amber dot marks a stamp older than the newest one on the row — the source
 * that will move at the next sync. "How I got here" opens the exact calls
 * with the parameters they ran with, which is the half that makes a row
 * checkable — an answer about the right week and one about the wrong week
 * name the same tool.
 *
 * Classes are the prototype's: `.srcs`/`.src` from the sheet, `.drill`,
 * `.ldrawer`, `.lpanel` from its cause-attribution block (counter-components
 * .css:1096–1110), which no Ask component had emitted until now.
 */

/** The row's newest stamp; a source older than it by this much gets the dot. */
const STALE_BEHIND_MS = 30 * 60_000

function clockOf(iso: string | null): string | null {
  if (!iso) return null
  const d = new Date(iso)
  return Number.isFinite(d.getTime()) ? threadClock(d) : null
}

/**
 * The same calls as `HowIGotHere`, always open — for a container that is
 * itself the disclosure (the thread's "Sources and steps").
 */
export function HowIGotHereList({ read, meta }: { read: ToolRead[]; meta: AskTurnMeta | null }) {
  if (read.length === 0) return null
  return (
    <div className="lpanel">
      {read.map((r) => {
        const label = labelFor(r.tool)
        const clock = clockOf(r.asOf)
        return (
          <p key={r.tool}>
            {label.done}
            {r.params ? `: ${r.params}` : ""}. {clock ? `Updated ${clock}.` : ""}
          </p>
        )
      })}
      {meta?.cached ? <p>Answered earlier today from the same data; nothing was read again.</p> : null}
    </div>
  )
}

/**
 * An answer served from the answer cache says so where the answer starts,
 * not in 9px mono at the foot. The tag names the run it replayed and offers
 * the one thing a reader might want instead: the model, fresh.
 */
export function CacheTag({ meta, onFresh }: { meta: AskTurnMeta | null; onFresh?: () => void }) {
  if (!meta?.cached) return null
  const clock = clockOf(meta.cachedAt)
  return (
    <div className="cachetag">
      <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M9 1.5L3.5 9h4l-.5 5.5L12.5 7h-4z" />
      </svg>
      {clock ? `Answered with the ${clock} data` : "Answered earlier"}
      {onFresh ? (
        <button type="button" onClick={onFresh}>
          Ask again
        </button>
      ) : null}
    </div>
  )
}
