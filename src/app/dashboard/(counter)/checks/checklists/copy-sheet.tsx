"use client"

import { useState } from "react"
import { Button, useAct } from "@/components/counter/ui"
import type { EditorTemplate } from "@/lib/counter/adapters/checks-checklists"
import { safely } from "@/lib/counter/safely"
import { Icon } from "../kit"
import { plural } from "./draft"
import { Sheet } from "./row-menu"

const tasksOf = (t: EditorTemplate) => t.sections.reduce((n, s) => n + s.items.length, 0)

/**
 * Pick the stores, read exactly what each one loses, copy. The copy replaces
 * their list for this check; each store keeps its own on or off. This page's
 * own changes save first, so what is copied is what is on screen.
 */
export function CopySheet({ from, others, phone, onCopy, onClose }: { from: EditorTemplate; others: EditorTemplate[]; phone: boolean; onCopy: (storeIds: string[]) => Promise<{ ok: true } | { ok: false; error: string }>; onClose: () => void }) {
  const [picked, setPicked] = useState<ReadonlySet<string>>(() => new Set(others.map((o) => o.storeId)))
  const [error, setError] = useState<string | null>(null)
  const { act, stateOf } = useAct()
  const chosen = others.filter((o) => picked.has(o.storeId))
  const one = chosen.length === 1 ? chosen[0].storeName : null
  const many = chosen.length === 2 ? "Both stores lose their" : `These ${chosen.length} stores lose their`

  const flip = (id: string) =>
    setPicked((p) => {
      const n = new Set(p)
      if (!n.delete(id)) n.add(id)
      return n
    })
  const copy = () =>
    act("copy", async () => {
      setError(null)
      const r = await safely(() => onCopy(chosen.map((o) => o.storeId)))
      if (r.ok) onClose()
      else setError(r.error)
      return r
    })

  return (
    <Sheet label={`Copy ${from.storeName}’s ${from.label} list`} phone={phone} onClose={onClose}>
      {others.map((o) => {
        const on = picked.has(o.storeId)
        return (
          <button key={o.storeId} type="button" role="checkbox" aria-checked={on} className="cle-ck" onClick={() => flip(o.storeId)}>
            <i aria-hidden>
              <Icon name="ok" size={16} />
            </i>
            <span>
              <b>{o.storeName}</b>
              <small>{on ? `Its ${plural(tasksOf(o), "task")} will be replaced` : "Stays as it is"}</small>
            </span>
          </button>
        )
      })}
      <p>
        {chosen.length === 0
          ? "Pick at least one store."
          : `${one ? `${one} loses its` : many} own ${from.label} tasks, steps, how-to photos and hours, and ${one ? "gets" : "get"} ${from.storeName}’s ${plural(tasksOf(from), "task")} instead. On or off stays as it is.`}
      </p>
      {error && (
        <p className="cle-bad" role="alert">
          {error}
        </p>
      )}
      <div className="cle-sheet__do">
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" state={stateOf("copy")} disabled={chosen.length === 0} onClick={copy}>
          {one ? `Copy to ${one}` : chosen.length > 0 ? `Copy to ${chosen.length} stores` : "Copy"}
        </Button>
      </div>
    </Sheet>
  )
}
