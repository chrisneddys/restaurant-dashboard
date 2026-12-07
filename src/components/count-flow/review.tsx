"use client"

import { useState } from "react"
import type { CrewCountItem } from "@/lib/checks/count-view"
import type { CountApi } from "./api"
import type { CountText as Tx } from "./text"
import { ItemRow } from "./list"

/**
 * The last look before the count is sent: everything on it, what was skipped
 * first, each one a tap from being counted or fixed. Sending closes the
 * store's week, so sending with items missing takes a second tap.
 */
export function Review({
  t,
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
  const [armed, setArmed] = useState(false)
  const rows = items.map((item, idx) => ({ item, idx }))
  const missing = rows.filter((r) => !saved[r.item.id])
  const counted = rows.filter((r) => saved[r.item.id])
  const left = missing.length

  const finish = async () => {
    if (!countId) return
    if (left > 0 && !armed) return setArmed(true)
    setBusy(true)
    setError("")
    try {
      const r = await api.finish(countId)
      if (r.ok) return onDone()
      if (r.signedOut) return onSignedOut()
      if (r.closed || r.weekDone) return onClosed()
      setError(r.error)
    } catch {
      setError(t.offline)
    } finally {
      setBusy(false)
    }
  }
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
      {left > 0 && (
        <section className="ckn__sec">
          <h2 className="ckn__sechead">{t.notCountedTap(left)}</h2>
          {missing.map(({ item, idx }, n) => (
            <ItemRow key={item.id} t={t} item={item} values={undefined} n={n} onOpen={() => onOpen(idx)} />
          ))}
        </section>
      )}
      {counted.length > 0 && (
        <section className="ckn__sec">
          <h2 className="ckn__sechead">{t.countedTap(counted.length)}</h2>
          {counted.map(({ item, idx }) => (
            <ItemRow key={item.id} t={t} item={item} values={saved[item.id]} n={8} onOpen={() => onOpen(idx)} />
          ))}
        </section>
      )}
      <p className="ckc__dim ckn__lock">{t.lockNote}</p>
      <div className="ckc__foot ckn__foot">
        {message && <div className="ckc__err ckn__err" role="alert">{message}</div>}
        {left > 0 && (
          <button type="button" className="ckc__btn" disabled={busy} onClick={() => onOpen(missing[0].idx)}>{t.goBack}</button>
        )}
        <button
          type="button"
          className={left > 0 ? `ckc__btn ckc__btn--ghost${armed ? " ckn__armed" : ""}` : "ckc__btn"}
          disabled={busy || !countId}
          onClick={() => void finish()}
        >
          {left > 0 ? (armed ? t.finishAgain(left) : t.finishAnyway) : t.finish}
        </button>
      </div>
    </>
  )
}
