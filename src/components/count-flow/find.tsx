"use client"

import { useState } from "react"
import type { CrewCountItem } from "@/lib/checks/count-view"
import { nameMatches } from "@/lib/checks/count-words"
import type { CountText as Tx } from "./text"
import { ItemRow } from "./list"

/** The items whose English or Spanish name has what was typed in it, in list order. */
export function findItems(items: CrewCountItem[], typed: string): Array<{ item: CrewCountItem; idx: number }> {
  return items.map((item, idx) => ({ item, idx })).filter((r) => nameMatches(r.item.name, typed))
}

/**
 * Find: a box to type part of a name into, from any item or the list. Three
 * long swipes to reach the Coke becomes two letters.
 */
export function Find({
  t,
  items,
  saved,
  onOpen,
  onBack,
}: {
  t: Tx
  items: CrewCountItem[]
  saved: Record<string, number[]>
  onOpen: (idx: number) => void
  onBack: () => void
}) {
  const [typed, setTyped] = useState("")
  const hits = findItems(items, typed)
  return (
    <>
      <div className="ckn__nav">
        <button type="button" className="ckc__btn ckc__btn--ghost ckn__navbtn" onClick={onBack}>‹ {t.close}</button>
      </div>
      <div className="ckn__find ckn-rise">
        <h1>{t.findTitle}</h1>
        <input
          type="search"
          autoFocus
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="none"
          spellCheck={false}
          enterKeyHint="search"
          aria-label={t.findTitle}
          placeholder={t.findBox}
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
        />
        {!typed.trim() && <p className="ckc__dim">{t.findHint}</p>}
        {typed.trim() && hits.length === 0 && <p className="ckb__alldone ckb__alldone--warn" role="status">{t.findNone}</p>}
      </div>
      <section className="ckn__sec" aria-live="polite">
        {hits.map(({ item, idx }, n) => (
          <ItemRow key={item.id} t={t} item={item} values={saved[item.id]} n={n} onOpen={() => onOpen(idx)} />
        ))}
      </section>
    </>
  )
}
