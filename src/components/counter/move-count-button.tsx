"use client"

import { useId, useState } from "react"
import { useRouter } from "next/navigation"
import { ModalDialog } from "@/components/counter/modal-dialog"
import { Button, ButtonRow } from "@/components/counter/ui"
import { loadMoveWeeks, moveCountToWeek, type MoveWeek } from "@/lib/counter/actions/count"

export type { MoveWeek }

export type MoveCountButtonProps = {
  /** The finished count to move. */
  countId: string
  /** The store it was counted at; with `weeks`, the store those weeks were found free at. */
  storeId: string
  /** The week it is filed in now, as the owner reads it: "Sun Dec 13". */
  weekLabel: string
  /**
   * The weeks it can go to, newest first (this week and the three before it
   * with no count at the store). Left out, the button asks for them
   * (`loadMoveWeeks`) when it is opened.
   */
  weeks?: MoveWeek[]
  /**
   * Called after a move lands, besides `router.refresh()`: a list the screen
   * read on its own (Past weeks, read when its tab opens) reads itself again.
   */
  onMoved?: () => void
}

/**
 * "Move to another week", for a finished count filed to the wrong week (owner
 * only; the action refuses anyone else). Opens the app's `ModalDialog` with
 * one button per week that has no count at that store: "Move to the week
 * ending Sun Dec 6". The move is `moveCountToWeek`, which checks again under
 * the store's lock; a refusal is shown in the dialog as sent.
 *
 * Built to drop into a "Past weeks" list as well as the count's own page.
 */
export function MoveCountButton({ countId, weekLabel, weeks: given, onMoved }: MoveCountButtonProps) {
  const router = useRouter()
  const titleId = useId()
  const [open, setOpen] = useState(false)
  const [weeks, setWeeks] = useState<MoveWeek[] | null>(given ?? null)
  const [loading, setLoading] = useState(false)
  const [moving, setMoving] = useState<string | null>(null)
  const [error, setError] = useState("")

  const show = async () => {
    setError("")
    setOpen(true)
    if (given) return setWeeks(given)
    setLoading(true)
    try {
      const r = await loadMoveWeeks(countId)
      if (r.ok) setWeeks(r.weeks)
      else setError(r.error)
    } catch {
      setError("That didn't load. Try again.")
    } finally {
      setLoading(false)
    }
  }

  const move = async (w: MoveWeek) => {
    setMoving(w.startDay)
    setError("")
    try {
      const r = await moveCountToWeek(countId, w.startDay)
      if (!r.ok) return setError(r.error)
      setOpen(false)
      onMoved?.()
      router.refresh()
    } catch {
      setError("That didn't work. Try again.")
    } finally {
      setMoving(null)
    }
  }

  return (
    <>
      <Button variant="plain" onClick={() => void show()}>
        Move to another week
      </Button>
      {open ? (
        <ModalDialog className="mv-dialog" onClose={() => (moving ? undefined : setOpen(false))} aria-labelledby={titleId}>
          <h2 id={titleId} className="mv-dialog__title">
            Which week is this inventory for?
          </h2>
          <p>It is filed in the week ending {weekLabel}. The numbers stay as they were counted.</p>
          {loading ? <p className="mv-dialog__dim">Looking for weeks with no inventory…</p> : null}
          {!loading && weeks && weeks.length === 0 ? (
            <p className="mv-dialog__dim">Every one of the last 4 weeks already has an inventory for this store.</p>
          ) : null}
          {weeks && weeks.length > 0 ? (
            <div className="mv-dialog__weeks">
              {weeks.map((w) => (
                <Button
                  key={w.startDay}
                  variant="plain"
                  state={moving === w.startDay ? "busy" : undefined}
                  disabled={moving !== null}
                  onClick={() => void move(w)}
                >
                  Move to the week ending {w.label}
                </Button>
              ))}
            </div>
          ) : null}
          {error ? (
            <p className="mv-dialog__error" role="alert">
              {error}
            </p>
          ) : null}
          <ButtonRow>
            <Button variant="quiet" disabled={moving !== null} onClick={() => setOpen(false)}>
              Cancel
            </Button>
          </ButtonRow>
        </ModalDialog>
      ) : null}
    </>
  )
}
