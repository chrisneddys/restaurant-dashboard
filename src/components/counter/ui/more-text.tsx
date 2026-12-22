"use client"

import { useMemo, useState, type ReactNode } from "react"
import { splitAnswer } from "./answer-split"

/**
 * `Answer`'s phone behaviour for the other long words on a page: a note, or
 * the reason under a to-do. On a phone it opens with its first sentence or
 * two and "More" shows the rest in place; the desk always shows all of it.
 *
 * It draws no element of its own, so the caller keeps its own `<p>` or
 * `<span>` and that element's look.
 */
export function MoreText({ children, noun = "note" }: { children: ReactNode; noun?: "note" | "summary" }) {
  const { lead, rest } = useMemo(() => splitAnswer(children), [children])
  const [open, setOpen] = useState(false)
  if (!rest) return <>{lead}</>
  return (
    <>
      {lead}
      <span className="cu-answer__rest" data-open={open ? "" : undefined}>
        {rest}
      </span>
      {/* Its word is drawn by the stylesheet: it is a control, not part of the text. */}
      <button
        type="button"
        className="cu-answer__more"
        aria-expanded={open}
        aria-label={open ? `Show less of this ${noun}` : `Show the whole ${noun}`}
        data-word={open ? "Less" : "More"}
        onClick={() => setOpen((o) => !o)}
      />
    </>
  )
}
