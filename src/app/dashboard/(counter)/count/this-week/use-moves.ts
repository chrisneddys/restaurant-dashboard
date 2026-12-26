"use client"

import { useRef } from "react"
import { useAct } from "@/components/counter/ui/act"
import { dismissMoveHint, recordMove, undoMove } from "@/lib/counter/actions/inventory-moves"
import type { MoveHint } from "@/lib/counter/inventory-moves"
import { useSay } from "../kit/bits"

const NOT_SAVED = "That didn\u2019t save. Try again."
const words = (error: string) => (error === "network" ? NOT_SAVED : error)

type Values = Parameters<typeof recordMove>[0]

/** Saving a move, taking one back, and answering "Did this move?". Each says what happened; the page's figures follow by themselves. */
export function useMoves() {
  const { act, busy } = useAct()
  const say = useSay()
  // A second tap before the page catches up is dropped; the server saves a repeat once too.
  const sending = useRef(false)
  const run = (key: string, work: Parameters<typeof act>[1], onDone: () => void) => {
    if (sending.current) return
    sending.current = true
    act(key, work, {
      onDone: () => { sending.current = false; onDone() },
      onFailed: (e) => { sending.current = false; say(words(e), { bad: true }) },
    })
  }
  const undo = (moveId: string) => run(moveId, () => undoMove({ moveId }), () => say("Taken back"))
  const move = (values: Values, said: string, then?: () => void) => {
    let id: string | undefined
    run("move", async () => {
      const r = await recordMove(values)
      if (r.ok) id = r.id
      return r
    }, () => {
      const made = id
      say(said, made ? { undo: () => undo(made) } : {})
      then?.()
    })
  }
  return { move, undo, run, busy, say }
}

export function useMoveAnswer() {
  const { move, run, busy, say } = useMoves()
  const yes = (h: MoveHint) =>
    move({
      fromStoreId: h.from.id, toStoreId: h.to.id, ingredientId: h.ingredientId, countItemId: h.suggest.countItemId,
      values: h.suggest.values, weekId: h.weekId, when: "week", source: "hint", at: h.at,
    }, `${h.suggest.words} moved to ${h.to.name}`)
  const no = (h: MoveHint) =>
    run("no", () => dismissMoveHint({ fromStoreId: h.from.id, toStoreId: h.to.id, ingredientId: h.ingredientId, weekKey: h.weekKey }), () => say("OK, it did not move"))
  return { yes, no, busy }
}
