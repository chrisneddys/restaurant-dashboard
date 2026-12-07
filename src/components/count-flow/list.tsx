"use client"

import { useMemo } from "react"
import type { CrewCountItem } from "@/lib/checks/count-view"
import type { CountText as Tx } from "./text"
import { summary } from "./numbers"
import { Photo } from "./photo"

/** The count list: every item with its picture and what is saved for it. */
export function List({
  t,
  firstName,
  notice,
  items,
  saved,
  doneCount,
  onOpen,
  onReview,
}: {
  t: Tx
  firstName: string
  notice: string
  items: CrewCountItem[]
  saved: Record<string, number[]>
  doneCount: number
  onOpen: (idx: number) => void
  onReview: () => void
}) {
  const sections = useMemo(() => {
    const out: Array<{ area: string; label: string; rows: Array<{ item: CrewCountItem; idx: number }> }> = []
    items.forEach((item, idx) => {
      const lastSection = out[out.length - 1]
      if (lastSection && lastSection.area === item.area) lastSection.rows.push({ item, idx })
      else out.push({ area: item.area, label: item.areaLabel, rows: [{ item, idx }] })
    })
    return out
  }, [items])
  const firstOpen = items.findIndex((i) => !saved[i.id])
  const pct = items.length ? Math.round((doneCount / items.length) * 100) : 0

  return (
    <>
      <div className="ckn__intro">
        <h1>{t.title}</h1>
        <p className="ckc__dim">{firstName ? t.hi(firstName) : t.hiOwner}</p>
        <div
          className="ckn__bar"
          role="progressbar"
          aria-label={t.progress(doneCount, items.length)}
          aria-valuemin={0}
          aria-valuemax={items.length}
          aria-valuenow={doneCount}
        >
          <i style={{ transform: `scaleX(${pct / 100})` }} />
        </div>
        <span className="ckn__mono">{t.progress(doneCount, items.length)}</span>
      </div>
      {notice && <p className="ckb__alldone ckb__alldone--warn" role="status">{notice}</p>}
      {firstOpen >= 0 && (
        <button type="button" className="ckc__btn" onClick={() => onOpen(firstOpen)}>
          {doneCount === 0 ? t.start : t.resume}
        </button>
      )}
      {sections.map((s) => (
        <section key={s.area} className="ckn__sec">
          <h2 className="ckn__sechead">{t.areas[s.area] ?? s.label}</h2>
          {s.rows.map(({ item, idx }, n) => {
            const v = saved[item.id]
            return (
              <button
                key={item.id}
                type="button"
                className={`ckn__row ckn-rise${v ? " done" : ""}`}
                style={{ animationDelay: `${Math.min(n, 8) * 36}ms` }}
                onClick={() => onOpen(idx)}
              >
                <Photo item={item} />
                <span className="ckn__rowtext">
                  <b>{item.name}</b>
                  <small>{v ? summary(item, v, t) : t.notYet}</small>
                </span>
                <span className="ckn__state" aria-hidden="true">{v ? "✓" : "›"}</span>
              </button>
            )
          })}
        </section>
      ))}
      <div className="ckc__foot ckn__foot">
        <button type="button" className="ckc__btn" disabled={doneCount === 0} onClick={onReview}>
          {t.review}
        </button>
      </div>
    </>
  )
}
