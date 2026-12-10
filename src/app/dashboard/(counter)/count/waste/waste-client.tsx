"use client"

import { useState, type CSSProperties } from "react"
import { Section, useCounterTransition } from "@/components/counter"
import { useAct } from "@/components/counter/ui"
import type { SectionSources } from "@/lib/counter/adapters/types"
import type { WasteSections } from "@/lib/counter/adapters/inventory-home"
import { deleteWaste } from "@/lib/counter/actions/count"
import { WASTE_REASONS } from "@/lib/counter/count-layers"
import {
  ALL, WASTE_REMINDER, dayLetter, failSay, smsHref, usd, wasteDollars, wasteGrid, wasteIn, wasteTop, type WasteBoard,
} from "@/lib/counter/inventory-home"
import { summarizeWaste } from "@/lib/counter/waste-picture"
import { isThrownOut } from "@/lib/counter/waste-reasons"
import { Icon, Photo, Rise, Screen, useQuery, useStore } from "../inventory-ui"
import { LogSheet } from "./log-sheet"

/**
 * Inventory — Waste. The question: what was thrown out in the last seven
 * days, why, and where?
 *
 * With nothing logged it says so, plainly ("ever" when the log has never been
 * used), and shows each store's seven days as squares, what can be logged,
 * and a text to remind a store. With entries: the total, bars by reason, each
 * store's share of its sales, the items thrown out most, and what was logged
 * behind "Show all", each with its Undo.
 *
 * Every figure is a real entry from the waste log; nothing here is a sample.
 * "Log waste" opens the sheet (`?log=1`, so a reload or a shared link opens
 * it too): a drawer on a phone, a dialog on the desk.
 */
export function WasteClient({ sections }: { sections: SectionSources<WasteSections> }) {
  const { pending } = useCounterTransition()
  return (
    <Screen title="Waste" leaf="Waste" meta="Last 7 days">
      <Section bare title="Waste" data={sections.waste} pending={pending} placeholder={<Loading />}>
        {(d) => (d ? <Waste board={d} /> : null)}
      </Section>
    </Screen>
  )
}

function Loading() {
  return (
    <>
      <span className="sr-only" role="status">Loading</span>
      <span className="ih-sk ih-sk--fig" />
      <span className="ih-sk ih-sk--sub" />
      <div className="ih-card"><span className="ih-sk ih-sk--block" /></div>
    </>
  )
}

const THROWN_REASONS = WASTE_REASONS.filter((r) => isThrownOut(r.id))
const REASONS_FIRST = 4
const ITEMS_FIRST = 3

function Waste({ board }: { board: WasteBoard }) {
  const query = useQuery()
  const picked = useStore()
  const scope = board.stores.some((s) => s.id === picked) ? picked! : ALL
  const list = wasteIn(board, scope)
  const logging = query.get("log") === "1"
  const { act, stateOf } = useAct()
  const [saved, setSaved] = useState<{ id: string | null; store: string; what: string; undone?: boolean; error?: string } | null>(null)
  const undoSaved = () => {
    if (!saved?.id) return
    const id = saved.id
    act(`undo:${id}`, async () => {
      const r = await deleteWaste(id)
      if (r.ok) setSaved((s) => (s ? { ...s, id: null, undone: true, error: undefined } : s))
      return r
    }, {
      // The entry stays saved, and Undo stays, to try again.
      onFailed: (error) => setSaved((s) => (s ? { ...s, error: failSay(error) } : s)),
    })
  }
  const where = scope === ALL ? "any store" : board.stores.find((s) => s.id === scope)!.name
  return (
    <>
      {saved ? (
        <div className="ih-card ih-first" role="status">
          <p>
            {saved.undone ? <><b>Removed.</b> {saved.what} at {saved.store} is no longer in the log.</> : <><b>Saved at {saved.store}:</b> {saved.what}.</>}
            {saved.error ? ` ${saved.error}` : ""}
          </p>
          {saved.id && !saved.undone ? (
            <button type="button" className="ih-btn ih-btn--sm" onClick={undoSaved} disabled={stateOf(`undo:${saved.id}`) === "busy"}>Undo</button>
          ) : null}
        </div>
      ) : null}
      {list.length === 0 ? (
        <>
          <div>
            <p className="ih-t20">{board.ever ? "No waste logged in the last 7 days" : "No waste logged, ever"}</p>
            <p className="ih-t14">
              {board.ever ? `Nothing at ${where} this week.` : "Not this week, not before, at any store."} Until it is logged, this page can&rsquo;t show what is thrown out.
            </p>
          </div>
          <Rise className="ih-card"><Grid board={board} /></Rise>
          <Rise i={1}>
            <p className="ih-cap">What can be logged</p>
            <div className="ih-chips ih-tagrow" style={{ marginTop: ".5rem" }}>
              {THROWN_REASONS.map((r) => <span key={r.id}>{r.label}</span>)}
            </div>
            <p className="ih-t14" style={{ marginTop: ".5rem" }}>Theft and vendor returns aren&rsquo;t waste, so they aren&rsquo;t logged here.</p>
          </Rise>
          <Rise i={2}>
            <a className="ih-btn ih-btn--block" href={smsHref([WASTE_REMINDER.en, WASTE_REMINDER.es])}><Icon name="text" />Remind the crew</a>
          </Rise>
        </>
      ) : (
        <Logged board={board} scope={scope} />
      )}
      <div className="ih-dock">
        <button type="button" className="ih-btn ih-btn--pri" onClick={() => query.push({ log: "1" })}>
          <Icon name="plus" />
          Log waste
        </button>
      </div>
      <LogSheet board={board} open={logging} onClose={() => query.replace({ log: null })} onSaved={setSaved} storeId={scope === ALL ? null : scope} />
    </>
  )
}

/** Each store's seven days: a filled square for a day with a log. */
function Grid({ board }: { board: WasteBoard }) {
  const rows = wasteGrid(board)
  return (
    <>
      <div className="ih-grid ih-grid--head" aria-hidden="true">
        <span />
        {board.days.map((d) => <span key={d} className="ih-cap">{dayLetter(d)}</span>)}
        <span />
      </div>
      {rows.map((r) => (
        <div key={r.id} className="ih-grid" role="img" aria-label={`${r.name}: ${r.total === 0 ? "nothing logged in the last 7 days" : `${r.total} ${r.total === 1 ? "entry" : "entries"}, logged on ${r.byDay.filter((n) => n > 0).length} of the last 7 days`}`}>
          <b className="ih-t16">{r.name}</b>
          {r.byDay.map((n, i) => <i key={board.days[i]} data-on={n > 0 ? "" : undefined} />)}
          <span className="ih-grid__n">{r.total}</span>
        </div>
      ))}
      <p className="ih-t14" style={{ padding: ".5rem 1rem .75rem", borderTop: "1px solid var(--line)" }}>
        A filled square for each day something is logged. Empty squares are days with no log.
      </p>
    </>
  )
}

function Logged({ board, scope }: { board: WasteBoard; scope: string }) {
  const [all, setAll] = useState(false)
  const { act } = useAct()
  const [failed, setFailed] = useState("")
  // Undo asks first, on the row itself: one tap never removes a log.
  const [asking, setAsking] = useState<string | null>(null)
  const list = wasteIn(board, scope)
  const total = wasteDollars(list)
  const unpriced = list.filter((e) => e.dollars === null).length
  const reasons = summarizeWaste(list.map((e) => ({ reason: e.reasonId, dollars: e.dollars }))).reasons
  const shown = reasons.slice(0, REASONS_FIRST)
  const rest = reasons.slice(REASONS_FIRST)
  const restDollars = rest.reduce((t, r) => t + (r.dollars ?? 0), 0)
  const top = Math.max(1, ...shown.map((r) => r.dollars ?? 0))
  const stores = board.stores.map((s) => {
    const d = wasteDollars(board.list.filter((e) => e.storeId === s.id))
    return { ...s, dollars: d, share: d !== null && s.sales !== null && s.sales > 0 ? d / s.sales : null }
  })
  const withShare = stores.every((s) => s.dollars === null || s.share !== null)
  const topStore = Math.max(1e-9, ...stores.map((s) => (withShare ? (s.share ?? 0) : (s.dollars ?? 0))))
  const items = wasteTop(list, ITEMS_FIRST)
  const undo = (id: string) => act(id, async () => {
    const r = await deleteWaste(id)
    if (r.ok) setFailed("")
    setAsking(null)
    return r
  }, {
    onFailed: (error) => {
      setFailed(failSay(error))
      setAsking(null)
    },
  })
  return (
    <div className="ih-cols2">
      <div>
        <p>
          <span className="ih-t20">{total === null ? "No prices yet" : usd(total)}</span>{" "}
          <span className="ih-t14">thrown out · {list.length} {list.length === 1 ? "log" : "logs"}{unpriced > 0 && total !== null ? ` · ${unpriced} with no price not included` : ""}</span>
        </p>
        <Rise className="ih-card ih-bars">
          <span className="ih-cap">Why</span>
          {shown.map((r, i) => (
            <div key={r.id} className="ih-bar">
              <span>{r.label}</span>
              <span className="ih-bar__track"><i style={{ width: `${Math.round(((r.dollars ?? 0) / top) * 100)}%`, "--i": i } as CSSProperties} /></span>
              <span className="ih-bar__n">{r.dollars === null ? "no price" : usd(r.dollars)}</span>
            </div>
          ))}
          {rest.length > 0 ? <span className="ih-t14">+ {rest.map((r) => r.label.toLowerCase()).join(" and ")} {usd(restDollars)}</span> : null}
        </Rise>
      </div>
      <div>
        {stores.length > 1 ? (
          <Rise i={1} className="ih-card ih-bars">
            <span className="ih-cap">{withShare ? "Share of each store's sales" : "By store"}</span>
            {stores.map((s, i) => (
              <div key={s.id} className="ih-bar">
                <span>{s.name}</span>
                <span className="ih-bar__track"><i style={{ width: `${Math.round(((withShare ? (s.share ?? 0) : (s.dollars ?? 0)) / topStore) * 100)}%`, "--i": i } as CSSProperties} /></span>
                <span className="ih-bar__n">{s.dollars === null ? "none" : withShare ? `${(s.share! * 100).toFixed(1)}%` : usd(s.dollars)}</span>
              </div>
            ))}
          </Rise>
        ) : null}
        {items.length > 0 ? (
          <Rise i={2} className="ih-card ih-rows">
            <span className="ih-cap" style={{ display: "block", padding: ".75rem 1rem .25rem" }}>Most thrown out</span>
            {items.map((x) => (
              <div key={x.name} className="ih-row" style={{ borderTop: 0 }}>
                <Photo rawName={x.rawName} name={x.name} ingredientId={x.ingredientId} hasPhoto={x.hasPhoto} />
                <div className="ih-row__main"><b className="ih-t16">{x.name}</b><span className="ih-t14">{x.mostly}</span></div>
                <b className="ih-t16">{usd(x.dollars)}</b>
              </div>
            ))}
          </Rise>
        ) : null}
        <div className="ih-links">
          <button type="button" className="ih-link" aria-expanded={all} onClick={() => setAll((v) => !v)}>{all ? "Hide the logs" : `Show all ${list.length} ${list.length === 1 ? "log" : "logs"}`}</button>
        </div>
        {all ? (
          <div className="ih-card ih-rows">
            {list.map((e) => (
              <div key={e.id} className="ih-row">
                <div className="ih-row__main">
                  <b className="ih-t16">{e.name}</b>
                  <span className="ih-t14">{e.amount} · {e.reason} · {e.when}{e.note ? ` · ${e.note}` : ""}</span>
                </div>
                {asking === e.id ? (
                  <span className="ih-dock__row" role="group" aria-label={`Remove the ${e.name} log, ${e.amount}, ${e.when}?`}>
                    <button type="button" className="ih-btn ih-btn--sm ih-btn--pri" onClick={() => undo(e.id)}>Remove it</button>
                    <button type="button" className="ih-btn ih-btn--sm" onClick={() => setAsking(null)}>Keep it</button>
                  </span>
                ) : (
                  <>
                    <b className="ih-t16">{e.dollars === null ? "no price" : usd(e.dollars)}</b>
                    <button type="button" className="ih-btn ih-btn--sm" onClick={() => setAsking(e.id)} aria-label={`Undo the ${e.name} log`}>Undo</button>
                  </>
                )}
              </div>
            ))}
          </div>
        ) : null}
        <p className="ih-status" role="status" data-tone="bad">{failed}</p>
      </div>
    </div>
  )
}
