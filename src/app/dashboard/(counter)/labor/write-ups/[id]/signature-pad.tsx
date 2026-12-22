"use client"

import { useRef, useState, type PointerEvent } from "react"
import { ModalDialog } from "@/components/counter/modal-dialog"
import { Button, ButtonRow, useAct, type ActResult } from "@/components/counter/ui"
import { SIGNATURE_BOX, strokesToPath } from "@/lib/counter/write-ups"

type Point = { x: number; y: number }

/** Sign with a finger, a pen or a mouse. Saved as a drawing, so it prints sharp. */
export function SignaturePad({
  name,
  step,
  onClose,
  onSign,
  onSigned,
}: {
  name: string
  step: string
  onClose: () => void
  onSign: (path: string) => Promise<ActResult>
  onSigned: () => void
}) {
  const [strokes, setStrokes] = useState<Point[][]>([])
  const drawing = useRef(false)
  const { act, stateOf, busy, error } = useAct()
  const path = strokesToPath(strokes)

  const at = (e: PointerEvent<SVGSVGElement>): Point => {
    const box = e.currentTarget.getBoundingClientRect()
    return { x: ((e.clientX - box.left) / box.width) * SIGNATURE_BOX.width, y: ((e.clientY - box.top) / box.height) * SIGNATURE_BOX.height }
  }
  const start = (e: PointerEvent<SVGSVGElement>) => {
    if (busy) return
    e.currentTarget.setPointerCapture(e.pointerId)
    drawing.current = true
    const p = at(e)
    setStrokes((s) => [...s, [p]])
  }
  const move = (e: PointerEvent<SVGSVGElement>) => {
    if (!drawing.current) return
    const p = at(e)
    setStrokes((s) => {
      const line = s[s.length - 1]
      const last = line?.[line.length - 1]
      // A point every few units is a smooth line at a fraction of the size.
      if (!line || !last || Math.hypot(p.x - last.x, p.y - last.y) < 4) return s
      return [...s.slice(0, -1), [...line, p]]
    })
  }
  const end = () => {
    drawing.current = false
  }

  return (
    <ModalDialog className="lk-scrim" onClose={busy ? undefined : onClose} aria-labelledby="lk-sign-title">
      <div className="lk-dialog">
        <h1 id="lk-sign-title">{name}, sign here</h1>
        <p className="lk-note">Signing says you read this {step.toLowerCase()} and talked about it. It does not say you agree. Once signed, it can’t be changed.</p>
        <svg
          className="lk-pad"
          viewBox={`0 0 ${SIGNATURE_BOX.width} ${SIGNATURE_BOX.height}`}
          role="img"
          aria-label="Signature box"
          onPointerDown={start}
          onPointerMove={move}
          onPointerUp={end}
          onPointerCancel={end}
        >
          <path d={path} />
        </svg>
        {error ? <p className="lk-err" role="alert">{error === "network" ? "No connection, so it didn't save. Try again." : error}</p> : null}
        <ButtonRow>
          <Button variant="primary" state={stateOf("sign")} disabled={path === ""} onClick={() => act("sign", () => onSign(path), { onDone: onSigned })}>
            Save the signature
          </Button>
          <Button disabled={busy || strokes.length === 0} onClick={() => setStrokes([])}>
            Clear
          </Button>
          <Button variant="quiet" disabled={busy} onClick={onClose}>
            Not now
          </Button>
        </ButtonRow>
      </div>
    </ModalDialog>
  )
}
