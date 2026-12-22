"use client"

import { useOptimistic, useState } from "react"
import { Section, useSurfaceHref } from "@/components/counter"
import { Answer, BarRows, BigNumber, BigNumbers, Button, ButtonLink, ButtonRow, PageTabs, useAct } from "@/components/counter/ui"
import { setReviewHandled } from "@/lib/counter/actions/reviews"
import type { ReviewCard, ReviewsData, ReviewsSections } from "@/lib/counter/adapters/reviews"
import type { SectionSources } from "@/lib/counter/adapters/types"
import { reviewsHref } from "@/lib/counter/links"
import { Capped, MoneyPage, OpenRow, OpenRows } from "@/app/dashboard/(counter)/money-ui"
import { Block, ReadRow, RecordHead } from "@/app/dashboard/(counter)/record-ui"

/** Reviews: the low ones to read and mark handled, everything that came in, and each store. */
export function ReviewsClient({ store, open, sections }: { store: string; open: string | null; sections: SectionSources<ReviewsSections> }) {
  return (
    <MoneyPage>
      <RecordHead title="Reviews" sub={`${store}, last 30 days`} />
      <Section bare title="Reviews" data={sections.reviews}>
        {(d) => <Body d={d} open={open} />}
      </Section>
    </MoneyPage>
  )
}

function Body({ d, open }: { d: ReviewsData; open: string | null }) {
  // A tap moves the review and the count at once; a failed save puts both back.
  const [moved, move] = useOptimistic(new Map<string, boolean>(), (m, x: { id: string; handled: boolean }) => new Map(m).set(x.id, x.handled))
  const cards = [...d.waiting.map((c) => ({ c, handled: false })), ...d.handled.map((c) => ({ c, handled: true }))]
  const isHandled = (x: (typeof cards)[number]) => moved.get(x.c.id) ?? x.handled
  const waiting = cards.filter((x) => !isHandled(x)).map((x) => x.c)
  const handled = cards.filter(isHandled).map((x) => x.c)
  return (
    <div className="lk-page">
      <Answer>{d.sentence}</Answer>
      <BigNumbers>
        <BigNumber label="Average" value={d.average} sub={d.count > 0 ? `of 5 stars, ${d.count} reviews` : undefined} missing={d.average === null ? "No reviews yet" : undefined} />
        <BigNumber label="One or two stars" value={String(d.low)} />
        <BigNumber label="Not handled yet" value={String(waiting.length)} />
      </BigNumbers>
      <PageTabs
        label="Review views"
        tabs={[
          { key: "read", label: "To read", content: <ToRead d={d} waiting={waiting} handled={handled} open={open} onMove={move} /> },
          { key: "all", label: "Everything", content: <Everything d={d} /> },
          { key: "stores", label: "By store", content: <ByStore d={d} /> },
        ]}
      />
    </div>
  )
}

type Move = (x: { id: string; handled: boolean }) => void

function ToRead({ d, waiting, handled, open, onMove }: { d: ReviewsData; waiting: ReviewCard[]; handled: ReviewCard[]; open: string | null; onMove: Move }) {
  const most = Math.max(1, ...d.reasons.map((r) => r.value))
  return (
    <div className="lk-two">
      <div className="lk-col">
        <Block title="Low reviews" note={waiting.length > 0 ? `${waiting.length} not handled yet` : undefined}>
          {waiting.length === 0 ? <p className="lk-note">Nothing left to handle.</p> : <Cards cards={waiting} open={open} onMove={onMove} startOpen />}
        </Block>
        {handled.length > 0 ? (
          <Block title="Handled" note={String(handled.length)}>
            <Cards cards={handled} open={open} onMove={onMove} />
          </Block>
        ) : null}
      </div>
      {d.low > 0 ? (
        <Block title="What went wrong" note={`${d.low - d.silent} with words`}>
          {d.reasons.length > 0 ? <BarRows rows={d.reasons.map((r) => ({ key: r.key, title: r.title, value: String(r.value), fill: (r.value / most) * 100 }))} /> : null}
          <p className="lk-note">
            Read from the guest’s own words, so one review can count twice.
            {d.silent > 0 ? ` ${d.silent} low ${d.silent === 1 ? "review has" : "reviews have"} only stars.` : ""}
          </p>
        </Block>
      ) : null}
    </div>
  )
}

/** One review open at a time; the rest are a line each. */
function Cards({ cards, open, onMove, startOpen }: { cards: ReviewCard[]; open: string | null; onMove: Move; startOpen?: boolean }) {
  const asked = cards.some((c) => c.id === open) ? open : null
  const [picked, setPicked] = useState<string | null>(asked)
  const shownId = cards.some((c) => c.id === picked) ? picked : startOpen ? cards[0].id : null
  return (
    <Capped rows={cards} cap={6} noun="reviews">
      {(shown) => (
        <OpenRows label="Low reviews">
          {shown.map((c) =>
            c.id === shownId ? (
              <OpenReview key={c.id} c={c} onMove={onMove} />
            ) : (
              <OpenRow key={c.id} lead={`${c.rating}★`} title={words(c)} sub={c.meta} onClick={() => setPicked(c.id)} />
            ),
          )}
        </OpenRows>
      )}
    </Capped>
  )
}

const words = (c: { text: string | null }) => (c.text ? `“${c.text}”` : "No words, only stars")

function OpenReview({ c, onMove }: { c: ReviewCard; onMove: Move }) {
  const href = useSurfaceHref()
  const { act, stateOf, error } = useAct()
  const handled = c.handled !== null
  return (
    <li className="lk-review">
      <Stars n={c.rating} />
      <p className={`lk-quote${c.text ? "" : " lk-quote--none"}`}>{words(c)}</p>
      <p className="lk-meta">{c.meta}</p>
      {c.items.length > 0 ? <p className="lk-meta">Ordered {c.items.join(", ")}</p> : null}
      {c.handled ? <p className="lk-meta">{c.handled}</p> : null}
      <ButtonRow>
        <Button
          variant={handled ? "plain" : "primary"}
          state={stateOf(c.id)}
          onClick={() => act(c.id, () => setReviewHandled(c.id, !handled), { optimistic: () => onMove({ id: c.id, handled: !handled }) })}
        >
          {handled ? "Not handled after all" : "Mark as handled"}
        </Button>
        {c.order ? <ButtonLink href={href(c.order.href)}>Open order {c.order.number}</ButtonLink> : null}
        <ButtonLink href={href(c.dayHref)}>See that day</ButtonLink>
      </ButtonRow>
      {error ? <p className="lk-err" role="alert">{error === "network" ? "Couldn’t save. Try again." : error}</p> : null}
      {c.order ? null : <p className="lk-note">This order isn’t on file, so there is nothing to open.</p>}
    </li>
  )
}

function Stars({ n }: { n: number }) {
  return (
    <p className="lk-stars" role="img" aria-label={`${n} of 5 stars`}>
      {"★".repeat(n)}
      <i>{"★".repeat(Math.max(0, 5 - n))}</i>
    </p>
  )
}

function Everything({ d }: { d: ReviewsData }) {
  return (
    <Block title="Latest reviews" note={d.count > d.latest.length ? `newest ${d.latest.length} of ${d.count}` : undefined}>
      {d.latest.length === 0 ? <p className="lk-note">None in the last 30 days.</p> : null}
      <Capped rows={d.latest} cap={8} noun="reviews">
        {(shown) => (
          <ul className="lk-list">
            {shown.map((r) => (
              <ReadRow key={r.id} title={r.text ? `“${r.text}”` : `${r.rating} ${r.rating === 1 ? "star" : "stars"}, no words`} sub={r.meta} end={`${r.rating}★`} />
            ))}
          </ul>
        )}
      </Capped>
    </Block>
  )
}

function ByStore({ d }: { d: ReviewsData }) {
  const href = useSurfaceHref()
  return (
    <Block title="Each store" note="lowest average first">
      <OpenRows label="Each store">
        {d.stores.map((s) => (
          <OpenRow
            key={s.storeId}
            lead={s.average}
            title={s.store}
            sub={`${s.count} ${s.count === 1 ? "review" : "reviews"}, ${s.low} low${s.waiting > 0 ? `, ${s.waiting} not handled` : ""}`}
            href={href(reviewsHref({ storeId: s.storeId }))}
          />
        ))}
      </OpenRows>
    </Block>
  )
}
