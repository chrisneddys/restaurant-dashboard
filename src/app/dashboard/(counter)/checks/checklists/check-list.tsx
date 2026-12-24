"use client"

import type { CSSProperties } from "react"
import type { EditorTemplate } from "@/lib/counter/adapters/checks-checklists"
import type { SaveStatus } from "./autosave"
import { counts, plural } from "./draft"
import { label12 } from "./hours-model"

/**
 * Every store's Night and Morning, each with its own on/off switch: pick one
 * to open it, or switch it off for its store without opening it.
 */
export function CheckList({
  stores,
  lists,
  status,
  current,
  onPick,
  onToggle,
}: {
  stores: Array<{ id: string; name: string }>
  lists: EditorTemplate[]
  status: Record<string, SaveStatus>
  /** The list open beside it; null on a phone, where it opens over the page. */
  current: string | null
  onPick: (key: string) => void
  onToggle: (key: string) => void
}) {
  let n = 0
  return (
    <div className="cle-lists">
      {stores.map((store) => (
        <section key={store.id} aria-label={store.name}>
          <h3 className="ckk-h">{store.name}</h3>
          {lists
            .filter((l) => l.storeId === store.id)
            .map((l) => {
              const stuck = status[l.key]?.kind === "invalid" || status[l.key]?.kind === "error"
              return (
                <div key={l.key} className="cle-r ckk-in" data-on={current === l.key ? "" : undefined} style={{ "--i": n++ } as CSSProperties}>
                  <button type="button" className="cle-r__pick" aria-current={current === l.key || undefined} onClick={() => onPick(l.key)}>
                    <b>{l.label}</b> <span>{plural(counts(l).tasks, "task")}</span>
                    {stuck ? (
                      <small className="ckk-warn">Not saved yet, open it to see why</small>
                    ) : (
                      <small>{l.enabled ? `Submit ${label12(l.submitFromMin)} to ${label12(l.dueAtMin)}` : "Off, crew don’t see it"}</small>
                    )}
                  </button>
                  <button type="button" role="switch" className="cle-r__sw" aria-checked={l.enabled} aria-label={`${store.name} ${l.label}`} onClick={() => onToggle(l.key)}>
                    <i aria-hidden />
                  </button>
                </div>
              )
            })}
        </section>
      ))}
    </div>
  )
}
