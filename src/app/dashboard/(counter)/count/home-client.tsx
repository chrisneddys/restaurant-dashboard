"use client"

import type { CSSProperties } from "react"
import { Section, StoreNames, useCounterTransition } from "@/components/counter"
import { Answer, BigNumber, BigNumbers, ButtonLink, ButtonRow, Card, Freshness, Status, type StatusTone } from "@/components/counter/ui"
import type { SectionSources } from "@/lib/counter/adapters/types"
import type { HomeCard, PlainHomeSections } from "@/lib/counter/adapters/inventory-plain"
import { listWords } from "@/lib/counter/bought-vs-sold-words"
import { doFirst, type WeekBoard } from "@/lib/counter/inventory-home"
import { STATUS_WORDS, usdWords, whoWords } from "@/lib/counter/inventory-plain"
import { PAST_COUNTS_HREF } from "@/lib/counter/nav"
import { addsUpOf, homeHead, weekStatus } from "./home-words"
import { CrewSaid } from "./crew-said"
import { HOME, Photo, Rise, Screen, StorePicks, StoreSquare, useInv } from "./inventory-ui"

/**
 * Inventory home (owner-picked layout C, 2026-12-17; drawn on the app's
 * shared blocks, owner-approved wireframe 2026-12-18). The question: which
 * store do I look at, and what will I find there?
 *
 * The Made Plain head from the cards' own figures: which stores add up and
 * which is missing the most, what is missing in dollars and how many items
 * add up across the stores, and Refresh. Then one white card per store (its
 * colour as a small square by its name): its status in words, three figures
 * (add up, missing a lot, over-ordered), up to three items to look at, who
 * took the inventory, and a button that opens the store's own screen. Under
 * the cards what crew wrote they need (only when they did), the Do first card, then starting an inventory, Sizes and list
 * and Past inventories.
 *
 * Page layout (DESIGN.md "Page layout"): the answer, the cards, one card and
 * one row of links. One all-stores load (the cards), this week's board (Do
 * first) and one small read (what crew need). One client for the desk and the phone.
 */
export function HomeClient({ sections }: { sections: SectionSources<PlainHomeSections> }) {
  const { pending } = useCounterTransition()
  const to = useInv()
  return (
    <Screen
      title="Inventory"
      leaf="Inventory"
      back={false}
      storeBar={false}
      aside={
        <Section title="Stores" bare pending={pending} data={sections.cards} placeholder={<StorePicks stores={null} current={null} />}>
          {(d) => (d ? <StorePicks stores={d.stores.map((c) => c.store)} current={null} /> : null)}
        </Section>
      }
    >
      <Section title="Your stores" bare pending={pending} data={sections.cards} placeholder={<HomeLoading />}>
        {(d) => (d ? <Home cards={d.stores} /> : null)}
      </Section>
      <Section title="Crew say you need" bare quietWhenEmpty data={sections.supplies} placeholder={null}>
        {(rows) => <CrewSaid rows={rows} />}
      </Section>
      <Section title="Do first" bare pending={pending} quietWhenEmpty data={sections.week} placeholder={<FirstLoading />}>
        {(d) => (d ? <First board={d} /> : null)}
      </Section>
      <ButtonRow>
        <ButtonLink href={to("/dashboard/count/walk", { store: null })}>Start an inventory</ButtonLink>
        <ButtonLink variant="quiet" href={to("/dashboard/count/setup", { store: null })}>Sizes and list</ButtonLink>
        <ButtonLink variant="quiet" href={to(PAST_COUNTS_HREF, { store: null })}>Past inventories</ButtonLink>
      </ButtonRow>
    </Screen>
  )
}

function Home({ cards }: { cards: HomeCard[] }) {
  const h = homeHead(cards)
  const left = h.unpriced.length > 0 && h.dollars !== null ? `Leaves out ${listWords(h.unpriced)}: no finished week, or no price on what is missing` : undefined
  return (
    <div className="ip-home">
      <div className="ip-plain">
        <Answer>
          {h.lead}
          {h.worst ? <b>{h.worst}</b> : null}
          {h.tail}
          {h.week ? <small>{h.week}</small> : null}
        </Answer>
        <BigNumbers>
          <BigNumber
            label="Missing, all stores"
            value={h.dollars === null ? null : usdWords(h.dollars)}
            missing={h.dollars === null ? "No store has a finished week with prices yet" : left}
          />
          <BigNumber
            label="Items that add up"
            value={h.stores > 0 ? `${h.ok} of ${h.of}` : null}
            vs={h.stores > 0 ? { change: "", tone: "flat", against: `across ${h.stores} ${h.stores === 1 ? "store" : "stores"}` } : undefined}
            missing={h.stores > 0 ? undefined : "No finished week yet"}
          />
        </BigNumbers>
        <Freshness />
      </div>
      <div className="cu-stores">
        <div className="cu-stores__in">
          {cards.map((c, i) => <StoreTile key={c.store.id} card={c} i={i} />)}
        </div>
      </div>
    </div>
  )
}

function statusOf(card: HomeCard): { tone: StatusTone; label: string } {
  return card.week ? weekStatus(card.week.tally) : { tone: "wait", label: "No week yet" }
}

/** One store: the shared store card's look, with its colour square, the items to look at and the way in. */
function StoreTile({ card, i }: { card: HomeCard; i: number }) {
  const to = useInv()
  const { store, last, week } = card
  const t = week?.tally
  const status = statusOf(card)
  return (
    <article className="cu-card cu-store ip-store" style={{ "--i": i } as CSSProperties} aria-label={store.name}>
      <span className="cu-store__top">
        <span className="cu-store__name"><StoreSquare accent={store.accent} />{store.name}</span>
        <Status tone={status.tone}>{status.label}</Status>
      </span>
      {t ? (
        <span className="cu-store__figs">
          <span><span className="cu-store__k">{STATUS_WORDS.ok}</span><span className="cu-store__v">{addsUpOf(t)}</span></span>
          <span><span className="cu-store__k">{STATUS_WORDS.missing}</span><span className="cu-store__v">{t.missing}</span></span>
          <span><span className="cu-store__k">{STATUS_WORDS.over}</span><span className="cu-store__v">{t.over}</span></span>
        </span>
      ) : null}
      {week && week.look.length > 0 ? (
        <span className="ip-look">
          <span className="ip-look__cap">To look at</span>
          {week.look.map((l) => (
            <span key={l.id} className="ip-look__item">
              <Photo rawName={l.rawName} name={l.name} ingredientId={l.id} hasPhoto={l.hasPhoto} />
              <span>{l.name}<span className="sr-only">, {STATUS_WORDS[l.tag]}</span></span>
            </span>
          ))}
        </span>
      ) : week ? (
        <span className="ip-look"><span className="ip-look__cap">Nothing stands out on this week</span></span>
      ) : null}
      <span className="cu-store__note">
        {week ? `Week of ${week.label}` : "No finished inventory yet"}
        {last ? <><br />{whoWords(last)}</> : null}
      </span>
      <span className="ip-store__go">
        <ButtonLink warm href={to(`${HOME}/store/${store.id}`, { store: null })}>Open {store.name}</ButtonLink>
      </span>
    </article>
  )
}

/** The Do first card: always there with something to do, so nothing under it moves. */
function First({ board }: { board: WeekBoard }) {
  const to = useInv()
  const first = doFirst(board)
  return (
    <Rise>
      <Card className="ip-first">
        {first ? (
          <>
            <p className="ip-first__say"><b>Do first:</b> {first.text}</p>
            <ButtonLink
              variant="primary"
              href={first.to.screen === "week"
                ? to("/dashboard/count/walk", { store: null })
                : to("/dashboard/count/walk", { store: first.to.storeId, finish: first.to.finish ? "1" : null })}
            >
              {first.button}
            </ButtonLink>
          </>
        ) : (
          <p className="ip-first__say"><b>Nothing to do first:</b> every store&rsquo;s inventory is in.</p>
        )}
      </Card>
    </Rise>
  )
}

/** The head and the cards before their figures: the same blocks, the store names as soon as they are known. */
function HomeLoading() {
  return (
    <div className="ip-home">
      <div className="ip-plain">
        <p className="cu-answer"><span className="ih-sk ih-sk--say" /><span className="ih-sk ih-sk--say ih-sk--half" /></p>
        <div className="cu-bigs">
          <div className="cu-bigs__in">
            {["Missing, all stores", "Items that add up"].map((label) => (
              <div key={label} className="cu-big">
                <span className="cu-big__label">{label}</span>
                <span className="cu-big__value"><span className="ih-sk ih-sk--big" /></span>
                <span className="cu-big__vs">&nbsp;</span>
              </div>
            ))}
          </div>
        </div>
        <p className="cu-fresh">&nbsp;</p>
      </div>
      <StoreNames>
        {(names) => (
          <div className="cu-stores">
            <div className="cu-stores__in">
              {(names ?? [null, null, null]).map((name, i) => (
                <div key={name ?? i} className="cu-card cu-store ip-store ip-store--loading">
                  <span className="cu-store__top">
                    {name ? <span className="cu-store__name"><i className="ih-sq" aria-hidden="true" />{name}</span> : <span className="ih-sk ih-sk--name" />}
                    <span className="ih-sk ih-sk--pill" />
                  </span>
                  <span className="cu-store__figs">
                    {[STATUS_WORDS.ok, STATUS_WORDS.missing, STATUS_WORDS.over].map((k) => (
                      <span key={k}><span className="cu-store__k">{k}</span><span className="cu-store__v"><span className="ih-sk ih-sk--line" /></span></span>
                    ))}
                  </span>
                  <span className="ip-look"><span className="ih-sk ih-sk--sub" /></span>
                  <span className="cu-store__note"><span className="ih-sk ih-sk--sub" /><span className="ih-sk ih-sk--sub" /></span>
                  <span className="ip-store__go"><span className="ih-sk ih-sk--btn" /></span>
                </div>
              ))}
              <span className="sr-only" role="status">Loading</span>
            </div>
          </div>
        )}
      </StoreNames>
    </div>
  )
}

function FirstLoading() {
  return (
    <div className="cu-card ip-first">
      <p className="ip-first__say"><span className="ih-sk ih-sk--say" /></p>
      <span className="ih-sk ih-sk--btn" />
    </div>
  )
}
