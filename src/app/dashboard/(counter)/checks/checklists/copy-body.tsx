"use client"

import { useState } from "react"
import type { StoreOption } from "@/lib/counter/adapters/checks"
import { Button, useAct } from "@/components/counter/ui"
import { plural } from "./draft"

export type CopyBodyProps = {
  storeName: string
  /** The check's name, "Morning". */
  label: string
  /** The stores that could get the list: every other store in the account. */
  others: StoreOption[]
  tasks: number
  steps: number
  onCopy: (storeIds: string[]) => Promise<{ ok: true; message?: string } | { ok: false; error: string }>
  onClose: () => void
}

/**
 * Pick the stores, read what changes for them, copy. The copy replaces
 * their list for this check (tasks, steps, how-to and hours); each store
 * keeps its own on/off for the check. Waits for this page's own changes to
 * save first, so what is copied is what is on screen.
 */
export function CopyBody({ storeName, label, others, tasks, steps, onCopy, onClose }: CopyBodyProps) {
  const [picked, setPicked] = useState<ReadonlySet<string>>(() => new Set(others.map((s) => s.id)))
  const [said, setSaid] = useState<{ ok: boolean; text: string } | null>(null)
  const { act, stateOf } = useAct()
  const chosen = others.filter((s) => picked.has(s.id))
  const to = chosen.length === 1 ? chosen[0].name : plural(chosen.length, "store")
  const what = `${plural(tasks, "task")}${steps ? ` and ${plural(steps, "step")}` : ""}`

  const copy = () =>
    act(
      "copy",
      async () => {
        setSaid(null)
        const r = await onCopy(chosen.map((s) => s.id))
        setSaid(r.ok ? { ok: true, text: r.message ?? "Copied." } : { ok: false, text: r.error })
        return r
      },
      { done: "Copied" },
    )

  return (
    <>
      <h2>
        Copy {storeName}&apos;s {label} list
      </h2>
      {others.length === 0 ? (
        <p>There are no other stores to copy to.</p>
      ) : (
        <>
          <p>
            Pick the stores that should get this list. It replaces their {label} tasks, steps, how-to photos and hours. Each
            store keeps its own on/off switch for {label}.
          </p>
          <div className="ckl-pick" role="group" aria-label="Stores to copy to">
            {others.map((s) => (
              <label key={s.id}>
                <input
                  type="checkbox"
                  checked={picked.has(s.id)}
                  onChange={(e) =>
                    setPicked((p) => {
                      const n = new Set(p)
                      if (e.target.checked) n.add(s.id)
                      else n.delete(s.id)
                      return n
                    })
                  }
                />
                {s.name}
              </label>
            ))}
          </div>
          {chosen.length > 0 && (
            <div className="ckl-warn">
              {to}{to.endsWith("s") ? "\u2019" : "\u2019s"} {label} list will be replaced by {storeName}&apos;s {what}.
            </div>
          )}
        </>
      )}
      {said && (
        <p className={`ck-msg ${said.ok ? "ck-msg--ok" : "ck-msg--bad"}`} role="status">
          {said.text}
        </p>
      )}
      <div className="ckl-dialog__do">
        <Button onClick={onClose}>{said?.ok ? "Close" : "Cancel"}</Button>
        {others.length > 0 && !said?.ok && (
          <Button variant="primary" state={stateOf("copy")} disabled={chosen.length === 0} onClick={copy}>
            Copy to {to}
          </Button>
        )}
      </div>
    </>
  )
}
