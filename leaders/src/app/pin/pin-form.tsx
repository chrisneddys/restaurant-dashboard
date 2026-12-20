"use client"

import { useActionState } from "react"
import { enterPin, type PinState } from "./actions"

export function PinForm() {
  const [state, act, busy] = useActionState<PinState, FormData>(enterPin, {})
  return (
    <form action={act} className="pin__form">
      <label className="pin__label" htmlFor="pin">
        PIN
      </label>
      <input id="pin" name="pin" className="pin__input" type="password" inputMode="numeric" autoComplete="current-password" pattern="[0-9]*" maxLength={12} required autoFocus />
      {state.error && (
        <p className="pin__error" role="alert">
          {state.error}
        </p>
      )}
      <button type="submit" className="btn btn--primary" disabled={busy} data-state={busy ? "busy" : undefined}>
        {busy ? "Checking…" : "Open the board"}
      </button>
    </form>
  )
}
