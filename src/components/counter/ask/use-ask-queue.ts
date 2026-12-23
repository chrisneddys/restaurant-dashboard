"use client"

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react"

/**
 * ASK, OR WAIT BEHIND THE ANSWER IN FLIGHT.
 *
 * The input never blocks: a question sent while an answer streams waits here
 * and goes out the moment that answer settles. One copy for every surface that
 * holds a thread (the two Ask pages, the bottom bar, the homepage box).
 */
export function useAskQueue({
  busy,
  sendNow,
  stop,
}: {
  busy: boolean
  /** Sends into the open thread. */
  sendNow: (question: string) => void
  stop: () => void
}) {
  const [waiting, setWaiting] = useState<string[]>([])
  const busyRef = useRef(busy)
  useLayoutEffect(() => {
    busyRef.current = busy
  })

  const submit = useCallback(
    (q: string) => {
      const t = q.trim()
      if (!t) return
      if (busyRef.current) setWaiting((w) => [...w, t])
      else sendNow(t)
    },
    [sendNow],
  )
  /*
   * Stop means stop: the answer in flight AND the questions queued behind it.
   * Otherwise the next waiting question went out the moment Stop was pressed.
   */
  const stopAll = useCallback(() => {
    setWaiting([])
    stop()
  }, [stop])
  /*
   * A question spoken over the answer goes FIRST: the answer stops, anything
   * typed and still waiting is dropped, and this is sent the moment the stop
   * settles (through the same outbox as any waiting question).
   */
  const interrupt = useCallback(
    (q: string) => {
      const t = q.trim()
      if (!t) return
      if (!busyRef.current) {
        sendNow(t)
        return
      }
      setWaiting([t])
      stop()
    },
    [sendNow, stop],
  )
  const clear = useCallback(() => setWaiting([]), [])

  /*
   * The moment the answer in flight settles, the next waiting question moves
   * to the outbox (decided during render, from the change in `busy`), and the
   * effect below sends it. Each outbox entry is sent exactly once.
   */
  const [outbox, setOutbox] = useState<{ q: string; n: number } | null>(null)
  const [wasBusy, setWasBusy] = useState(busy)
  if (wasBusy !== busy) {
    setWasBusy(busy)
    if (!busy && waiting.length > 0) {
      setWaiting(waiting.slice(1))
      setOutbox({ q: waiting[0], n: (outbox?.n ?? 0) + 1 })
    }
  }
  const sentRef = useRef(0)
  useEffect(() => {
    if (!outbox || sentRef.current === outbox.n) return
    sentRef.current = outbox.n
    sendNow(outbox.q)
  }, [outbox, sendNow])

  return { waiting, submit, stopAll, interrupt, clear }
}
