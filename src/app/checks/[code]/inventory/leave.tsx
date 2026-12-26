"use client"

import { useEffect, useState, type ReactNode, type RefObject } from "react"
import { useConfirm } from "@/components/count-flow/confirm"
import type { CountText } from "@/components/count-flow/text"

/** Where a person goes from an item: back where they came from, the list, Find, or the next item without this one. */
export type Leave = "back" | "list" | "find" | "skip"
export type LeaveRef = RefObject<((to: Leave) => void) | null>

/** Leaving an item asks first when a number was typed and not saved. `leaveRef` is how the bars outside the item leave it. */
export function useLeave({ t, dirty, typed, leaveRef, onLeave, onSave }: {
  t: CountText
  dirty: boolean
  /** The numbers typed, in words; empty when they were only taken away. */
  typed: string
  leaveRef: LeaveRef
  onLeave: (to: Leave) => void
  onSave: (then: Leave) => void
}): { leave: (to: Leave) => void; asking: boolean; sheet: ReactNode } {
  const [ask, setAsk] = useState<Leave | null>(null)
  // Answered only by a tap that comes after the question could be read.
  const read = useConfirm()
  const leave = (to: Leave) => {
    if (!dirty) return onLeave(to)
    read.ask()
    setAsk(to)
  }
  useEffect(() => {
    leaveRef.current = leave
    return () => {
      leaveRef.current = null
    }
  })
  const answer = (go: (to: Leave) => void) => {
    if (!ask || !read.ready()) return
    read.off()
    setAsk(null)
    go(ask)
  }
  const say = typed ? t.unsaved(typed) : t.unsavedPlain
  const wait = read.state === "wait" || undefined
  return {
    leave,
    asking: ask !== null,
    sheet: ask && (
      <>
        <div className="cki-dim" />
        <div className="cki-sheet" role="alertdialog" aria-label={say}>
          <p>{say}</p>
          <button type="button" className="cki-big" data-wait={wait} onClick={() => answer(onSave)}>{t.saveIt}</button>
          <button type="button" className="cki-big q" data-wait={wait} onClick={() => answer(onLeave)}>{t.throwAway}</button>
        </div>
      </>
    ),
  }
}
