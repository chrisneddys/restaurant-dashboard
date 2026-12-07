"use client"

import { useState } from "react"
import type { CountApi } from "./api"
import type { CountText as Tx } from "./text"

/** The last look before the count is sent. */
export function Review({
  t,
  api,
  countId,
  left,
  missing,
  onBack,
  onDone,
  onSignedOut,
  onClosed,
}: {
  t: Tx
  api: CountApi
  countId: string | null
  left: number
  /** The names of what is not counted yet, in list order. */
  missing: string[]
  onBack: () => void
  onDone: () => void
  onSignedOut: () => void
  onClosed: () => void
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  // Sending with items missing closes the store's week: it takes a second tap.
  const [armed, setArmed] = useState(false)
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
  return (
    <div className="ckn__review ckn-rise">
      <h1>{t.review}</h1>
      <p className={left > 0 ? "ckb__alldone ckb__alldone--warn" : "ckb__alldone"}>{left > 0 ? t.left(left) : t.allIn}</p>
      {left > 0 && (
        <p className="ckn__missing">
          <b>{t.missing}</b> {missing.slice(0, 8).join(", ")}
          {missing.length > 8 ? `, ${t.andMore(missing.length - 8)}` : ""}
        </p>
      )}
      <p className="ckc__dim ckn__lock">{t.lockNote}</p>
      <div className="ckc__err" role="alert">{busy ? t.sending : error}</div>
      {left > 0 && (
        <button type="button" className="ckc__btn" disabled={busy} onClick={onBack}>{t.goBack}</button>
      )}
      <button
        type="button"
        className={left > 0 ? "ckc__btn ckc__btn--ghost" : "ckc__btn"}
        disabled={busy || !countId}
        onClick={() => void finish()}
      >
        {left > 0 ? (armed ? t.finishAgain(left) : t.finishAnyway) : t.finish}
      </button>
      {left === 0 && (
        <button type="button" className="ckc__btn ckc__btn--ghost" disabled={busy} onClick={onBack}>‹ {t.back}</button>
      )}
    </div>
  )
}
