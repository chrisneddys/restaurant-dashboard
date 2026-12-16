"use client"

import Link from "next/link"
import { Section, StoreNames, useCounterTransition } from "@/components/counter"
import { HomeLine, HomeList } from "@/components/counter/ui"
import type { SectionSources } from "@/lib/counter/adapters/types"
import type { HomeSections } from "@/lib/counter/adapters/inventory-home"
import { ALL, boughtLine, daySay, doFirst, missingLine, orderLine, statePill, tileSub, wasteLine, type WeekBoard } from "@/lib/counter/inventory-home"
import { PAST_COUNTS_HREF } from "@/lib/counter/nav"
import { HOME, Pill, Ring, Rise, Screen, useInv, useStore } from "./inventory-ui"

/**
 * Inventory home (owner-approved 2026-12-07). The question: where does each
 * store's inventory stand this week, and what does it say?
 *
 * No tabs. A tile per store (items entered of the list, and its state in
 * words), one "Do first" line when something needs doing, then a home list of
 * four lines, each carrying its own answer and opening its own screen: To
 * order, Bought vs sold, Not accounted for, Waste.
 *
 * Page layout (DESIGN.md "Page layout", "Home list"): the tiles and the list
 * are the page; every line's screen follows rules 2 to 7 on its own. The
 * four lines stream one by one, each holding its own space while it loads.
 * One client for the desk and the phone; the desk sets the tiles beside the
 * list.
 */
export function HomeClient({ sections }: { sections: SectionSources<HomeSections> }) {
  const { pending } = useCounterTransition()
  const to = useInv()
  const scope = useStore() ?? ALL
  const line = { pending, bare: true, quietWhenEmpty: true } as const
  return (
    <Screen title="Inventory" leaf="Inventory" back={false} meta={daySay(new Date().toISOString())}>
      <div className="ih-home">
        <div>
          <Section title="This week" data={sections.week} placeholder={<TilesLoading />} {...line}>
            {(d) => (d ? <Tiles board={d} /> : null)}
          </Section>
        </div>
        <div>
          <HomeList label="What the inventory says">
            <Section title="To order" data={sections.order} placeholder={<HomeLine label="To order" href={to(`${HOME}/orders`)} loading />} {...line}>
              {(d) => (d ? <HomeLine label="To order" href={to(`${HOME}/orders`)} {...orderLine(d, scope)} /> : null)}
            </Section>
            <Section title="Bought vs sold" data={sections.bought} placeholder={<HomeLine label="Bought vs sold" href={to(`${HOME}/bought`)} loading />} {...line}>
              {(d) => (d ? <HomeLine label="Bought vs sold" href={to(`${HOME}/bought`)} {...boughtLine(d.stores.find((s) => s.id === scope) ?? d.company)} /> : null)}
            </Section>
            <Section title="Not accounted for" data={sections.missing} placeholder={<HomeLine label="Not accounted for" href={to(`${HOME}/missing`)} loading />} {...line}>
              {(d) => (d ? <HomeLine label="Not accounted for" href={to(`${HOME}/missing`)} {...missingLine(d, scope)} /> : null)}
            </Section>
            <Section title="Waste" data={sections.waste} placeholder={<HomeLine label="Waste" href={to(`${HOME}/waste`)} loading />} {...line}>
              {(d) => (d ? (
                <HomeLine
                  label="Waste"
                  href={to(`${HOME}/waste`)}
                  {...wasteLine(d, scope)}
                  action={<Link className="ih-btn" href={to(`${HOME}/waste`, { log: "1" })}>Log waste</Link>}
                />
              ) : null)}
            </Section>
          </HomeList>
          {/* Always in reach (#375): these two lived only under Not accounted for's rows. Both keep the picked store. */}
          <div className="ih-links">
            <Link className="ih-link" href={to("/dashboard/count/setup")}>Sizes and list</Link>
            <Link className="ih-link" href={to(PAST_COUNTS_HREF)}>Past inventories</Link>
          </div>
        </div>
      </div>
    </Screen>
  )
}

function Tiles({ board }: { board: WeekBoard }) {
  const to = useInv()
  const first = doFirst(board)
  const week = to(`${HOME}/week`)
  return (
    <>
      <p className="ih-cap">This week&rsquo;s inventory · items of {board.list}</p>
      <div className="ih-tiles">
        {board.stores.map((s, i) => {
          const pill = statePill(board, s)
          return (
            <Rise key={s.id} i={i}>
              <Link className="ih-card ih-tile" href={to(`${HOME}/week`, { store: s.id })}>
                <Ring n={s.entered} of={board.list} tone={pill.tone} />
                <span className="ih-t16">{s.name}</span>
                <Pill tone={pill.tone}>{pill.words}</Pill>
                <span className="ih-t14 ih-tile__sub">{tileSub(board, s)}</span>
              </Link>
            </Rise>
          )
        })}
      </div>
      {/* Always there, so the list under it never moves: with nothing to do it says so. */}
      <Rise i={board.stores.length} className="ih-card ih-first">
        {first ? (
          <>
            <p><b>Do first:</b> {first.text}</p>
            <Link
              className="ih-btn ih-btn--pri"
              href={first.to.screen === "week" ? week : to("/dashboard/count/walk", { store: first.to.storeId, finish: first.to.finish ? "1" : null })}
            >
              {first.button}
            </Link>
          </>
        ) : (
          <p><b>Nothing to do first:</b> every store&rsquo;s inventory is in.</p>
        )}
      </Rise>
    </>
  )
}

/** The tiles before their figures: the same boxes, rings as empty tracks. */
function TilesLoading() {
  return (
    <>
      {/* The caption's words are known before the list's size: only the number waits. */}
      <p className="ih-cap">This week&rsquo;s inventory · items of <span className="ih-sk ih-sk--num" /></p>
      <StoreNames>
        {(names) => (
          <div className="ih-tiles">
            {(names ?? [null, null, null]).map((name, i) => (
              <div key={name ?? i} className="ih-card ih-tile">
                <Ring n={null} of={0} />
                {name ? <span className="ih-t16">{name}</span> : <span className="ih-sk ih-sk--name" />}
                <span className="ih-sk ih-sk--pill" />
                <span className="ih-sk ih-sk--line" />
              </div>
            ))}
          </div>
        )}
      </StoreNames>
      {/* The Do first line as tall as it lands: two lines of words and a button. */}
      <div className="ih-card ih-first">
        <span className="ih-row__main"><span className="ih-sk ih-sk--sub" /><span className="ih-sk ih-sk--sub" /></span>
        <span className="ih-sk ih-sk--btn" />
        <span className="sr-only">Loading</span>
      </div>
    </>
  )
}
