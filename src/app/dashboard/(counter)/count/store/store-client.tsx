"use client"

import Link from "next/link"
import { useSearchParams } from "next/navigation"
import type { CSSProperties } from "react"
import { Section, StoreNamed, useCounterTransition } from "@/components/counter"
import { PageTabs } from "@/components/counter/ui"
import type { SectionSources } from "@/lib/counter/adapters/types"
import type { PlainStoreSections, StoreHead } from "@/lib/counter/adapters/inventory-plain"
import { whoWords } from "@/lib/counter/inventory-plain"
import { HOME, Screen, useInv } from "../inventory-ui"
import { AddsUp, AddsUpLoading } from "./adds-up"
import { OrderTab } from "./order-tab"
import { PastWeeksTab } from "./past-weeks"

/**
 * One store's inventory (owner-picked layout C, 2026-12-17). The question:
 * at this store, last week, what adds up, what was over-ordered and what is
 * missing?
 *
 * The store's name is always on screen, in its own colour, with the week and
 * who took the inventory that closes it; the arrows step through its finished
 * inventories (`?week=`, the closing one's id) and the chips switch store.
 * Three tabs (`?tab=`): How it adds up (the sentence, four filter tiles and
 * every item worst first, each opening in place), To order, and Past weeks.
 * To order and Past weeks load when first opened; an item's weeks and the
 * other stores load when it is first opened.
 *
 * Page layout (DESIGN.md "Page layout"): the head, then tabs. How it adds up
 * holds the answer and three blocks (tiles, key, the list, capped with
 * "Show all"). One client for the desk and the phone.
 */
export function StoreClient({ storeId, sections }: { storeId: string; sections: SectionSources<PlainStoreSections> }) {
  const { pending } = useCounterTransition()
  return (
    <Screen title="Inventory" leaf="One store" storeBar={false}>
      <Section title="The store" bare pending={pending} data={sections.head} placeholder={<HeadLoading storeId={storeId} />}>
        {(head) => (head ? <Head head={head} /> : <p className="ih-lede">That store is not on this account.</p>)}
      </Section>
      <PageTabs
        label="What to see at this store"
        initial="adds"
        tabs={[
          {
            key: "adds",
            label: "How it adds up",
            content: (
              <Section title="How it adds up" bare pending={pending} data={sections.week} placeholder={<AddsUpLoading />}>
                {(week) => <AddsUp week={week} storeId={storeId} />}
              </Section>
            ),
          },
          { key: "order", label: "To order", content: <OrderTab storeId={storeId} /> },
          { key: "past", label: "Past weeks", content: <PastWeeksTab storeId={storeId} /> },
        ]}
      />
    </Screen>
  )
}

/** Where a store or week link keeps the open tab: How it adds up is the default and left out. */
function useTab(): string | null {
  const tab = useSearchParams().get("tab")
  return tab && tab !== "adds" ? tab : null
}

function Head({ head }: { head: StoreHead }) {
  const to = useInv()
  const tab = useTab()
  const here = `${HOME}/store/${head.store.id}`
  const who = head.week ? whoWords(head.week.who) : head.last ? `Only one inventory so far. ${whoWords(head.last)}` : "No finished inventory yet"
  return (
    <div className="ip-head" style={{ "--c": head.store.accent } as CSSProperties}>
      <nav className="ip-chips" aria-label="Pick a store">
        {head.stores.map((s) => (
          <Link
            key={s.id}
            className="ip-chip"
            style={{ "--c": s.accent } as CSSProperties}
            href={to(`${HOME}/store/${s.id}`, { store: null, tab })}
            aria-current={s.id === head.store.id ? "page" : undefined}
          >
            {s.name}
          </Link>
        ))}
      </nav>
      <div className="ip-banner">
        <b className="ip-banner__name">{head.store.name}</b>
        {head.week ? (
          <span className="ip-step">
            {head.older ? (
              <Link className="ip-step__btn" href={to(here, { store: null, week: head.older, tab })} aria-label="The week before">‹</Link>
            ) : (
              <span className="ip-step__btn" aria-disabled="true">‹</span>
            )}
            <span className="ip-banner__cap">Week of {head.week.label}</span>
            {head.newer ? (
              <Link className="ip-step__btn" href={to(here, { store: null, week: head.newer, tab })} aria-label="The week after">›</Link>
            ) : (
              <span className="ip-step__btn" aria-disabled="true">›</span>
            )}
          </span>
        ) : null}
        <span className="ip-banner__cap">{who}</span>
      </div>
    </div>
  )
}

/** The head before it lands: the store's name from the section's store list, the banner's place held. */
function HeadLoading({ storeId }: { storeId: string }) {
  return (
    <div className="ip-head">
      <div className="ip-chips"><span className="ih-sk ip-sk--chip" /><span className="ih-sk ip-sk--chip" /><span className="ih-sk ip-sk--chip" /></div>
      <div className="ip-banner ip-banner--loading">
        <StoreNamed id={storeId}>{(name) => (name ? <b className="ip-banner__name">{name}</b> : <span className="ih-sk ih-sk--name" />)}</StoreNamed>
        <span className="ip-banner__cap">&nbsp;</span>
        <span className="sr-only" role="status">Loading</span>
      </div>
    </div>
  )
}
