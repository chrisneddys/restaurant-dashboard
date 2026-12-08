"use client"

import Link from "next/link"
import { Section, useCounterTransition } from "@/components/counter"
import type { SectionSources } from "@/lib/counter/adapters/types"
import type { WeekSections } from "@/lib/counter/adapters/inventory-home"
import {
  WEEK_DAYS, closesSay, daySay, finishText, finishTextMany, smsHref, statePill, weekNote, weekRowSub, type WeekBoard, type WeekStore,
} from "@/lib/counter/inventory-home"
import { Chevron, Icon, Pill, Ring, Rise, Screen, useInv, useStore } from "../inventory-ui"

/**
 * Inventory — This week. The question: which stores have sent this week's
 * inventory, and what gets the rest in?
 *
 * The answer (N of M finished, and when the week closes), the seven days with
 * Sunday as the last, then one block: a row per store with its state, and for
 * one that is entered and not sent, "Finish it" (its inventory, at the last
 * step) and "Text" (a text message with the words and the store's crew link
 * filled in; the app holds no phone numbers, so nobody is filled in). One
 * main button, when two or more are unfinished, opens one message that names
 * each store beside its own link.
 */
export function WeekClient({ sections }: { sections: SectionSources<WeekSections> }) {
  const { pending } = useCounterTransition()
  return (
    <Screen title="This week" leaf="This week" meta={daySay(new Date().toISOString())}>
      <Section bare title="This week" data={sections.week} pending={pending} placeholder={<WeekLoading />}>
        {(d) => (d ? <Week board={d} /> : null)}
      </Section>
    </Screen>
  )
}

function Week({ board }: { board: WeekBoard }) {
  const picked = useStore()
  const done = board.stores.filter((s) => s.state === "finished").length
  const open = board.stores.filter((s) => s.state === "open")
  // The picked store first; the rest stay, because the week is one picture.
  const rows = [...board.stores].sort((a, b) => Number(b.id === picked) - Number(a.id === picked))
  const sample = finishText(null)
  const note = weekNote(board)
  return (
    <>
      <div className="ih-headrow">
        <span className="ih-t20">{done} of {board.stores.length} finished</span>
        <span className="ih-t14">{closesSay(board)}</span>
      </div>
      <div className="ih-strip" aria-label={`Today is ${WEEK_DAYS[board.weekday]}. The week closes Sunday night.`}>
        {WEEK_DAYS.map((d, i) => (
          <span key={d} className="ih-cap" data-day={i === board.weekday ? "today" : i === 6 ? "deadline" : undefined}>
            {d}
            <i />
          </span>
        ))}
      </div>
      <Rise className="ih-card ih-rows">
        {rows.map((s) => <StoreRow key={s.id} board={board} store={s} />)}
      </Rise>
      {note ? <Rise i={1}><p className="ih-t14">{note}</p></Rise> : null}
      {open.length > 0 ? (
        <Rise i={2} className="ih-note">
          <span className="ih-cap">The text they get · English and Spanish</span>
          <p className="ih-sms">{sample.en.replace(/\.$/, ": [link]")}{"\n"}{sample.es.replace(/\.$/, ": [link]")}</p>
        </Rise>
      ) : null}
      {open.length > 1 ? (
        <div className="ih-dock">
          <a className="ih-btn ih-btn--pri" href={smsHref([finishTextMany(open)])}>
            <Icon name="text" />
            {open.length === 2 ? "Text both: tap Finish" : `Text all ${open.length}: tap Finish`}
          </a>
        </div>
      ) : null}
    </>
  )
}

function StoreRow({ board, store: s }: { board: WeekBoard; store: WeekStore }) {
  const to = useInv()
  const pill = statePill(board, s)
  const inventory = to("/dashboard/count/walk", { store: s.id, finish: s.state === "open" ? "1" : null })
  return (
    <div className="ih-wrow">
      <Ring n={s.entered} of={board.list} tone={pill.tone} />
      <div className="ih-row__main">
        <span className="ih-wrow__name">
          <b className="ih-t16">{s.name}</b>
          <Pill tone={pill.tone}>{pill.words}</Pill>
        </span>
        <span className="ih-t14">{weekRowSub(board, s)}</span>
      </div>
      <Link href={inventory} aria-label={`Open ${s.name}'s inventory`} className="ih-back"><Chevron /></Link>
      {s.state === "finished" ? null : (
        <div className="ih-wrow__acts">
          <Link className="ih-btn ih-btn--sm" href={inventory}>{s.state === "open" ? "Finish it" : "Start it"}</Link>
          {/* The text says "tap Finish": only for an inventory that is entered. */}
          {s.state === "open" ? <a className="ih-btn ih-btn--sm" href={smsHref([finishTextMany([s])])}><Icon name="text" />Text</a> : null}
        </div>
      )}
    </div>
  )
}

function WeekLoading() {
  return (
    <>
      <span className="sr-only" role="status">Loading</span>
      <div className="ih-headrow"><span className="ih-sk ih-sk--fig" /><span className="ih-sk ih-sk--sub" /></div>
      <div className="ih-strip" aria-hidden="true">
        {WEEK_DAYS.map((d) => <span key={d} className="ih-cap">{d}<i /></span>)}
      </div>
      <div className="ih-card ih-rows">
        {[0, 1, 2].map((i) => (
          <div key={i} className="ih-wrow">
            <Ring n={null} of={0} />
            <div className="ih-row__main"><span className="ih-sk ih-sk--fig" /><span className="ih-sk ih-sk--sub" /></div>
          </div>
        ))}
      </div>
    </>
  )
}
