"use client"

import { useEffect, useEffectEvent, useRef, useState } from "react"
import type { CrewCountItem } from "@/lib/checks/count-view"
import type { CountApi } from "./api"
import { sayRefusal, type CountText as Tx } from "./text"
import { ItemRow } from "./list"
import { armedClass, useConfirm } from "./confirm"

/** How many done items the last look lists before "Show all". */
const SHORT = 6

/**
 * The last look before the inventory is sent: how much is missing, what
 * sending does and the Send button first, then what was skipped and what is
 * done (the first few of each, and "Show all"), each a tap from being fixed. Sending closes the
 * store's week, so sending with items missing takes a second tap, and one
 * that comes after the question has been on screen long enough to read.
 */
export function Review({
  t,
  autoSend = false,
  api,
  countId,
  items,
  saved,
  onOpen,
  onBack,
  onDone,
  onSignedOut,
  onClosed,
}: {
  t: Tx
  /** Reached by saving the last item: sends at once when nothing is missing. */
  autoSend?: boolean
  api: CountApi
  countId: string | null
  items: CrewCountItem[]
  saved: Record<string, number[]>
  /** Opens an item to count or change; saving it comes back here. */
  onOpen: (idx: number) => void
  onBack: () => void
  onDone: () => void
  onSignedOut: () => void
  onClosed: () => void
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  // Sending with items missing is asked once, and answered only by a tap that comes after the question could be read.
  const anyway = useConfirm()
  const armed = anyway.state !== "off"
  const rows = items.map((item, idx) => ({ item, idx }))
  const missing = rows.filter((r) => !saved[r.item.id])
  const counted = rows.filter((r) => saved[r.item.id])
  const left = missing.length
  // The done items start as a short list: the page is not 29 rows before anything else.
  const [all, setAll] = useState(false)
  const shown = all ? counted : counted.slice(0, SHORT)
  const [allMissing, setAllMissing] = useState(false)
  const missingShown = allMissing ? missing : missing.slice(0, SHORT)

  const finish = async () => {
    if (!countId) return
    if (left > 0 && !anyway.ok()) return
    setBusy(true)
    setError("")
    try {
      const r = await api.finish(countId)
      if (r.ok) return onDone()
      if (r.signedOut) return onSignedOut()
      if (r.closed || r.weekDone) return onClosed()
      setError(sayRefusal(t, r.error))
    } catch {
      setError(t.offline)
    } finally {
      setBusy(false)
    }
  }
  // Sent once, on arrival, when every item is in. Not again on a refusal or a re-render.
  const autoTried = useRef(false)
  const sendNow = useEffectEvent(() => void finish())
  useEffect(() => {
    if (!autoSend || autoTried.current || left > 0 || !countId) return
    autoTried.current = true
    sendNow()
  }, [autoSend, left, countId])
  const message = busy ? t.sending : error

  return (
    <>
      <div className="ckn__nav">
        <button type="button" className="ckc__btn ckc__btn--ghost ckn__navbtn" disabled={busy} onClick={onBack}>‹ {t.back}</button>
      </div>
      <div className="ckn__intro ckn-rise">
        <h1>{t.checkTitle}</h1>
        <p className={left > 0 ? "ckb__alldone ckb__alldone--warn" : "ckb__alldone"}>{left > 0 ? t.left(left) : t.allIn}</p>
      </div>
      {/* What sending does, and Send, before either list: seen without scrolling past every item. */}
      <div className="ckn__send">
        <p className="ckn__lock">{t.lockNote}</p>
        {message && <div className="ckc__err ckn__err" role="alert">{message}</div>}
        {left > 0 && (
          <button type="button" className="ckc__btn" disabled={busy} onClick={() => onOpen(missing[0].idx)}>{t.goBack}</button>
        )}
        <button
          type="button"
          className={left > 0 ? `ckc__btn ckc__btn--ghost${armedClass(anyway.state)}` : "ckc__btn"}
          aria-disabled={(left > 0 && anyway.state === "wait") || undefined}
          disabled={busy || !countId}
          onClick={() => void finish()}
        >
          {left > 0 ? (armed ? t.finishAgain(left) : t.finishAnyway) : t.finish}
        </button>
      </div>
      {left > 0 && (
        <section className="ckn__sec">
          <h2 className="ckn__sechead">{t.notCountedTap(left)}</h2>
          {missingShown.map(({ item, idx }, n) => (
            <ItemRow key={item.id} t={t} item={item} values={undefined} n={n} onOpen={() => onOpen(idx)} />
          ))}
          {missingShown.length < left && (
            <button type="button" className="ckc__btn ckc__btn--ghost" onClick={() => setAllMissing(true)}>{t.showAll(left)}</button>
          )}
        </section>
      )}
      {counted.length > 0 && (
        <section className="ckn__sec">
          <h2 className="ckn__sechead">{t.countedTap(counted.length)}</h2>
          {shown.map(({ item, idx }) => (
            <ItemRow key={item.id} t={t} item={item} values={saved[item.id]} n={8} onOpen={() => onOpen(idx)} />
          ))}
          {shown.length < counted.length && (
            <button type="button" className="ckc__btn ckc__btn--ghost" onClick={() => setAll(true)}>{t.showAll(counted.length)}</button>
          )}
        </section>
      )}
    </>
  )
}
