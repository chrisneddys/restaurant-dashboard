"use client"

import { useEffect, useId, useState, type CSSProperties } from "react"
import Link from "next/link"
import type { PastWeek, Sheet } from "@/lib/counter/adapters/inventory-plain"
import { openPastWeeks, openSheet, type Loaded } from "@/lib/counter/actions/inventory-plain"
import { missingALotWords, whoWords } from "@/lib/counter/inventory-plain"
import { HOME, useInv } from "../inventory-ui"
import { useTabOpened } from "./lazy"
import { PastWeekActions } from "./past-week-actions"

const FAILED = "This did not load. Try again."

/**
 * Past weeks: every finished inventory of the store, newest first (the
 * owner's "past inventories with who did them", 2026-12-17). Each week says
 * who, when, how long, and how much was missing a lot; "See this week" opens
 * it on How it adds up, and "Inventory sheet" opens the sheet as it was
 * typed in place. A week with no inventory says so.
 *
 * Read the first time the tab opens (`openPastWeeks`); a sheet is read the
 * first time it opens (`openSheet`). Neither is read with the page.
 */
export function PastWeeksTab({ storeId }: { storeId: string }) {
  const opened = useTabOpened("past")
  const [got, setGot] = useState<Loaded<PastWeek[]> | null>(null)
  const [tries, setTries] = useState(0)
  useEffect(() => {
    if (!opened) return
    let live = true
    openPastWeeks({ storeId }).then(
      (r) => live && setGot(r),
      () => live && setGot({ ok: false, error: FAILED }),
    )
    return () => {
      live = false
    }
  }, [opened, storeId, tries])
  // A move changes which week an inventory is in: the list is read again (the page itself refreshes too).
  const reload = () => setTries((n) => n + 1)
  if (!got) return <PastLoading />
  if (!got.ok) {
    return (
      <p className="ih-status" data-tone="bad" role="status">
        {got.error} <button type="button" className="ih-link" onClick={() => { setGot(null); setTries(tries + 1) }}>Try again</button>
      </p>
    )
  }
  if (got.data.length === 0) return <p className="ih-lede">No finished inventory at this store yet.</p>
  return (
    <ol className="ip-past" data-fresh="">
      {got.data.map((w, i) => (w.kind === "done" ? <DoneWeek key={w.countId} week={w} storeId={storeId} i={i} onMoved={reload} /> : <li key={`none-${w.label}`} className="ip-past__row ip-past__row--none" style={{ "--i": i } as CSSProperties}>
        <b className="ih-t16">{w.label}</b>
        <span className="ih-t14">No inventory that week</span>
      </li>))}
    </ol>
  )
}

function DoneWeek({ week, storeId, i, onMoved }: { week: Extract<PastWeek, { kind: "done" }>; storeId: string; i: number; onMoved: () => void }) {
  const to = useInv()
  const [open, setOpen] = useState(false)
  const id = useId()
  const lost = missingALotWords(week.tally)
  return (
    <li className="ip-past__row" style={{ "--i": i } as CSSProperties}>
      <div className="ip-past__main">
        <b className="ih-t16">{week.label}</b>
        <span className="ih-t14">{whoWords(week.who)}</span>
        <span className="ih-t14" data-tone={week.tally.missing > 0 ? "bad" : undefined}>{lost}</span>
      </div>
      <div className="ip-past__btns">
        <Link className="ih-btn ih-btn--sm" href={to(`${HOME}/store/${storeId}`, { store: null, week: week.countId })}>See this week</Link>
        <button type="button" className="ih-btn ih-btn--sm" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
          Inventory sheet
        </button>
        <PastWeekActions countId={week.countId} storeId={storeId} weekLabel={week.weekEnding} onMoved={onMoved} />
      </div>
      <div id={id} className="ip-sheet" hidden={!open}>
        {open ? <SheetOpen storeId={storeId} countId={week.countId} /> : null}
      </div>
    </li>
  )
}

function SheetOpen({ storeId, countId }: { storeId: string; countId: string }) {
  const [got, setGot] = useState<Loaded<Sheet> | null>(null)
  const [tries, setTries] = useState(0)
  useEffect(() => {
    let live = true
    openSheet({ storeId, countId }).then(
      (r) => live && setGot(r),
      () => live && setGot({ ok: false, error: FAILED }),
    )
    return () => {
      live = false
    }
  }, [storeId, countId, tries])
  if (!got) return <span className="ih-sk ih-sk--block" />
  if (!got.ok) {
    return (
      <p className="ih-status" data-tone="bad" role="status">
        {got.error} <button type="button" className="ih-link" onClick={() => { setGot(null); setTries(tries + 1) }}>Try again</button>
      </p>
    )
  }
  if (got.data.rows.length === 0) return <p className="ih-t14">Nothing was entered on this sheet.</p>
  return (
    <div className="ip-sheet__table" role="table" aria-label="The inventory sheet as entered" data-fresh="">
      <div className="ip-sheet__row ip-sheet__row--head" role="row">
        <span role="columnheader">Item</span>
        <span role="columnheader">As entered</span>
        <span role="columnheader">Comes to</span>
        <span role="columnheader">Week before</span>
        <span role="columnheader">Change</span>
      </div>
      {got.data.rows.map((r) => (
        <div key={r.id} className="ip-sheet__row" role="row">
          <span role="cell"><b>{r.name}</b></span>
          <span role="cell">{r.typed}</span>
          <span role="cell">{r.comesTo ?? "—"}</span>
          <span role="cell">{r.before ?? "—"}</span>
          <span role="cell">{r.change ?? "—"}</span>
        </div>
      ))}
    </div>
  )
}

export function PastLoading() {
  return (
    <div className="ip-past">
      <span className="sr-only" role="status">Loading</span>
      {[0, 1, 2].map((i) => (
        <div key={i} className="ip-past__row"><span className="ih-sk ih-sk--block" /></div>
      ))}
    </div>
  )
}
