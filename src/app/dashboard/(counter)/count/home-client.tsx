"use client"

import Link from "next/link"
import type { CSSProperties } from "react"
import { Section, StoreNames, useCounterTransition } from "@/components/counter"
import type { SectionSources } from "@/lib/counter/adapters/types"
import type { HomeCard, PlainHomeSections } from "@/lib/counter/adapters/inventory-plain"
import { daySay, doFirst, type WeekBoard } from "@/lib/counter/inventory-home"
import { STATUS_WORDS, whoWords } from "@/lib/counter/inventory-plain"
import { PAST_COUNTS_HREF } from "@/lib/counter/nav"
import { HOME, Photo, Rise, Screen, useInv } from "./inventory-ui"

/**
 * Inventory home (owner-picked layout C, 2026-12-17). The question: which
 * store do I look at, and what will I find there?
 *
 * One card per store, in that store's own colour, so the store is never in
 * doubt: a ring of the items that add up out of the items on its last
 * finished inventory, when it was done and by whom, three figures (add up,
 * missing a lot, over-ordered), and up to three items to look at. Each card
 * opens the store's own screen. Under the cards the Do first line, then
 * starting an inventory, Sizes and list and Past inventories.
 *
 * Page layout (DESIGN.md "Page layout"): the cards are the page, nothing
 * under them but one line and three links. One all-stores load (the cards)
 * and this week's board (Do first). One client for the desk and the phone.
 */
export function HomeClient({ sections }: { sections: SectionSources<PlainHomeSections> }) {
  const { pending } = useCounterTransition()
  const to = useInv()
  return (
    <Screen title="Inventory" leaf="Inventory" back={false} storeBar={false} meta={daySay(new Date().toISOString())}>
      <Section title="Your stores" bare pending={pending} data={sections.cards} placeholder={<CardsLoading />}>
        {(d) => (d ? <Cards cards={d.stores} /> : null)}
      </Section>
      <Section title="Do first" bare pending={pending} quietWhenEmpty data={sections.week} placeholder={<FirstLoading />}>
        {(d) => (d ? <First board={d} /> : null)}
      </Section>
      <div className="ih-links">
        <Link className="ih-btn" href={to("/dashboard/count/walk", { store: null })}>Start an inventory</Link>
        <Link className="ih-link" href={to("/dashboard/count/setup", { store: null })}>Sizes and list</Link>
        <Link className="ih-link" href={to(PAST_COUNTS_HREF, { store: null })}>Past inventories</Link>
      </div>
    </Screen>
  )
}

function Cards({ cards }: { cards: HomeCard[] }) {
  return (
    <div className="ip-cards">
      {cards.map((c, i) => <Card key={c.store.id} card={c} i={i} />)}
    </div>
  )
}

function Card({ card, i }: { card: HomeCard; i: number }) {
  const to = useInv()
  const { store, last, week } = card
  const t = week?.tally
  const listed = t ? t.ok + t.missing + t.over + t.cant : 0
  return (
    <Link
      className="ip-card"
      href={to(`${HOME}/store/${store.id}`, { store: null })}
      style={{ "--c": store.accent, "--i": i } as CSSProperties}
    >
      <span className="ip-card__top">
        <b className="ip-card__name">{store.name}</b>
        <StoreRing n={t ? t.ok : null} of={listed} />
      </span>
      <span className="ip-card__cap">
        {week ? `Week of ${week.label}` : "No finished inventory yet"}
        {last ? <><br />{whoWords(last)}</> : null}
      </span>
      {t ? (
        <span className="ip-card__trio">
          <span><b>{t.ok}</b>{STATUS_WORDS.ok}</span>
          <span><b>{t.missing}</b>{STATUS_WORDS.missing}</span>
          <span><b>{t.over}</b>{STATUS_WORDS.over}</span>
        </span>
      ) : null}
      {week && week.look.length > 0 ? (
        <span className="ip-card__look">
          <span className="ip-card__lookcap">To look at</span>
          {week.look.map((l) => (
            <span key={l.id} className="ip-card__item">
              <Photo rawName={l.rawName} name={l.name} ingredientId={l.id} hasPhoto={l.hasPhoto} />
              <span>{l.name}<span className="sr-only">, {STATUS_WORDS[l.tag]}</span></span>
            </span>
          ))}
        </span>
      ) : week ? (
        <span className="ip-card__look"><span className="ip-card__lookcap">Nothing stands out</span></span>
      ) : null}
      <span className="ip-card__go">Open {store.name} <span aria-hidden="true">→</span></span>
    </Link>
  )
}

const RING_R = 19
const RING_C = 2 * Math.PI * RING_R

/** Items that add up of the items on the inventory, as a ring with the number inside. */
function StoreRing({ n, of }: { n: number | null; of: number }) {
  const share = n !== null && of > 0 ? Math.min(1, n / of) : 0
  return (
    <span className="ip-ring">
      <svg viewBox="0 0 46 46" aria-hidden="true">
        <circle className="ip-ring__track" cx="23" cy="23" r={RING_R} strokeWidth="5" />
        {share > 0 ? (
          <circle
            className="ip-ring__arc"
            cx="23" cy="23" r={RING_R} strokeWidth="5"
            strokeDasharray={RING_C}
            strokeDashoffset={RING_C * (1 - share)}
            style={{ "--len": RING_C } as CSSProperties}
          />
        ) : null}
      </svg>
      {n !== null ? <><b aria-hidden="true">{n}</b><span className="sr-only">{n} of {of} items add up</span></> : null}
    </span>
  )
}

/** The Do first line: always there with something to do, so nothing under it moves. */
function First({ board }: { board: WeekBoard }) {
  const to = useInv()
  const first = doFirst(board)
  return (
    <Rise className="ih-card ih-first">
      {first ? (
        <>
          <p><b>Do first:</b> {first.text}</p>
          <Link
            className="ih-btn ih-btn--pri"
            href={first.to.screen === "week"
              ? to("/dashboard/count/walk", { store: null })
              : to("/dashboard/count/walk", { store: first.to.storeId, finish: first.to.finish ? "1" : null })}
          >
            {first.button}
          </Link>
        </>
      ) : (
        <p><b>Nothing to do first:</b> every store&rsquo;s inventory is in.</p>
      )}
    </Rise>
  )
}

/** The cards before their figures: the same boxes, the store names as soon as they are known. */
function CardsLoading() {
  return (
    <StoreNames>
      {(names) => (
        <div className="ip-cards">
          {(names ?? [null, null, null]).map((name, i) => (
            <div key={name ?? i} className="ip-card ip-card--loading">
              <span className="ip-card__top">
                {name ? <b className="ip-card__name">{name}</b> : <span className="ih-sk ih-sk--name" />}
                <StoreRing n={null} of={0} />
              </span>
              <span className="ip-card__cap"><span className="ih-sk ih-sk--sub" /><br /><span className="ih-sk ih-sk--sub" /></span>
              <span className="ip-card__trio"><span className="ih-sk ih-sk--line" /></span>
              <span className="ip-card__look"><span className="ih-sk ih-sk--line" /></span>
              <span className="ip-card__go"><span className="ih-sk ih-sk--sub" /></span>
            </div>
          ))}
          <span className="sr-only" role="status">Loading</span>
        </div>
      )}
    </StoreNames>
  )
}

function FirstLoading() {
  return (
    <div className="ih-card ih-first">
      <span className="ih-row__main"><span className="ih-sk ih-sk--sub" /><span className="ih-sk ih-sk--sub" /></span>
      <span className="ih-sk ih-sk--btn" />
    </div>
  )
}
