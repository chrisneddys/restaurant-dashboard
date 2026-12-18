"use client"

import type { EditorTemplate } from "@/lib/counter/adapters/checks"
import { cardLine } from "./draft"
import { Switch } from "./switch"

/**
 * Morning and Night, side by side: tap a card to edit that check. Each card
 * says its hours and counts and carries the check's own on/off switch for
 * this store.
 */
export function CheckCards({
  drafts,
  kinds,
  kind,
  storeName,
  phone,
  onPick,
  onToggle,
}: {
  drafts: Record<string, EditorTemplate>
  kinds: string[]
  kind: string
  storeName: string
  phone?: boolean
  onPick: (kind: string) => void
  onToggle: (kind: string) => void
}) {
  return (
    <div className="ckl-cards" role="group" aria-label="Check">
      {kinds.map((k) => {
        const d = drafts[k]
        const picked = k === kind
        return (
          <div key={k} className="ckl-card" data-picked={picked ? "" : undefined}>
            <button type="button" className="ckl-card__pick" aria-pressed={picked} onClick={() => onPick(k)}>
              <span className="ckl-card__name">{d.label}</span>
              <span className="ckl-card__line">{cardLine(d, phone)}</span>
            </button>
            <Switch
              on={d.enabled}
              text={phone ? undefined : d.enabled ? "On" : "Off"}
              label={`${d.label} at ${storeName}: ${d.enabled ? "on" : "off"}`}
              onToggle={() => onToggle(k)}
            />
          </div>
        )
      })}
    </div>
  )
}
