"use client"

import { Answer, BigNumber, type Vs } from "@/components/counter/ui"

/**
 * One sentence, then the figure that answers it, then the change. Drawn with
 * the shared `Answer` and `BigNumber`, so it reads like P&L and Invoices.
 */
export function PlainHead({
  sentence,
  figure,
  figureLabel,
  delta,
  deltaLabel,
}: {
  sentence: string
  figure: string | null
  figureLabel: string
  delta: number | null
  deltaLabel: string
}) {
  const vs: Vs | undefined =
    delta === null
      ? undefined
      : delta === 0
        ? { change: "", tone: "flat", against: `Same as ${deltaLabel.replace(/^vs /, "")}` }
        : { change: `${delta > 0 ? "▲" : "▼"} ${Math.abs(delta)} pts`, tone: delta > 0 ? "up" : "down", against: deltaLabel }
  return (
    <div className="ck-plain">
      <Answer>{sentence}</Answer>
      {/* No figure, no figure row: a lone "—" under a sentence that already
          says nothing was due repeats it as a glyph (design review 2026-11-11). */}
      {figure === null ? null : <BigNumber label={figureLabel} value={figure} vs={vs} />}
    </div>
  )
}
