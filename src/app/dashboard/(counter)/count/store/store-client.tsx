"use client"

import dynamic from "next/dynamic"
import type { ReactNode } from "react"
import { IntentLink as Link } from "@/components/counter/shell/intent-link"
import { useSearchParams } from "next/navigation"
import { LoadingBlock, Section, StoreNamed, useCounterTransition } from "@/components/counter"
import { PageTabs } from "@/components/counter/ui"
import type { SectionSources } from "@/lib/counter/adapters/types"
import type { PlainStoreSections, StoreHead } from "@/lib/counter/adapters/inventory-plain"
import { whoWords } from "@/lib/counter/inventory-plain"
import { HOME, Screen, StorePicks, StoreSquare, useInv } from "../inventory-ui"
import { useTabOpened } from "./lazy"
import { AddsUp, AddsUpLoading, PlainHead, PlainHeadLoading } from "./adds-up"

// The other two tabs are their own chunks: their code is fetched when the tab
// is first opened, not with the page (the store screen sat at its bundle budget).
const OrderTab = dynamic(() => import("./order-tab").then((m) => m.OrderTab), { loading: () => <LoadingBlock /> })
const PastWeeksTab = dynamic(() => import("./past-weeks").then((m) => m.PastWeeksTab), { loading: () => <LoadingBlock /> })

/**
 * One store's inventory (owner-picked layout C, 2026-12-17; drawn on the
 * app's shared blocks, owner-approved wireframe 2026-12-18). The question:
 * at this store, last week, what adds up, what was over-ordered and what is
 * missing?
 *
 * The head: the title with the store picks beside it (All is the home), the
 * store's name with its colour square and the week arrows (`?week=`, the
 * closing inventory's id), then the Made Plain head: the sentence, what went
 * missing in dollars and how many items add up, each against the week
 * before, and who took the inventory with Refresh. Then three tabs
 * (`?tab=`): How it adds up (four filter tiles and every item worst first,
 * each opening in place), To order, and Past weeks. To order and Past weeks
 * load when first opened; an item's weeks and the other stores load when it
 * is first opened.
 *
 * Page layout (DESIGN.md "Page layout"): the answer, then tabs. How it adds
 * up holds three blocks (tiles, key, the list capped with "Show all"). One
 * client for the desk and the phone.
 */
export function StoreClient({ storeId, sections }: { storeId: string; sections: SectionSources<PlainStoreSections> }) {
  const { pending } = useCounterTransition()
  return (
    <Screen
      title="Inventory"
      leaf="One store"
      storeBar={false}
      aside={
        <Section title="Stores" bare pending={pending} data={sections.head} placeholder={<StorePicks stores={null} current={storeId} />}>
          {(head) => (head ? <StorePicks stores={head.stores} current={head.store.id} /> : null)}
        </Section>
      }
    >
      <Section title="The store" bare pending={pending} data={sections.head} placeholder={<HeadLoading storeId={storeId} />}>
        {(head) => (head ? <Head head={head} /> : <p className="ih-lede">That store is not on this account.</p>)}
      </Section>
      <Section title="This week" bare pending={pending} data={sections.week} placeholder={<PlainHeadLoading />}>
        {(week) => <PlainHead week={week} storeId={storeId} />}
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
                {(week) => <AddsUp week={week} />}
              </Section>
            ),
          },
          { key: "order", label: "To order", content: <WhenOpened tab="order"><OrderTab storeId={storeId} /></WhenOpened> },
          { key: "past", label: "Past weeks", content: <WhenOpened tab="past"><PastWeeksTab storeId={storeId} /></WhenOpened> },
        ]}
      />
    </Screen>
  )
}

/** Where a week link keeps the open tab: How it adds up is the default and left out. */
function useTab(): string | null {
  const tab = useSearchParams().get("tab")
  return tab && tab !== "adds" ? tab : null
}

/** The store's name in its colour square, and the week arrows beside it. */
function Head({ head }: { head: StoreHead }) {
  const to = useInv()
  const tab = useTab()
  const here = `${HOME}/store/${head.store.id}`
  return (
    <div className="ip-where">
      <h3 className="ip-where__name">
        <StoreSquare accent={head.store.accent} />
        {head.store.name}
      </h3>
      {head.week ? (
        <span className="ip-step">
          {head.older ? (
            <Link className="ip-step__btn" href={to(here, { store: null, week: head.older, tab })} aria-label="The week before">‹</Link>
          ) : (
            <span className="ip-step__btn" aria-disabled="true">‹</span>
          )}
          <span className="ip-step__label">Week of {head.week.label}</span>
          {head.newer ? (
            <Link className="ip-step__btn" href={to(here, { store: null, week: head.newer, tab })} aria-label="The week after">›</Link>
          ) : (
            <span className="ip-step__btn" aria-disabled="true">›</span>
          )}
        </span>
      ) : (
        <span className="ip-where__who">{head.last ? `Only one inventory so far. ${whoWords(head.last)}` : "No finished inventory yet"}</span>
      )}
    </div>
  )
}

/** The head before it lands: the store's name from the section's store list, the arrows' place held. */
function HeadLoading({ storeId }: { storeId: string }) {
  return (
    <div className="ip-where">
      <StoreNamed id={storeId}>
        {(name) => (name ? <h3 className="ip-where__name"><i className="ih-sq" aria-hidden="true" />{name}</h3> : <span className="ih-sk ih-sk--name" />)}
      </StoreNamed>
      <span className="ip-step" aria-hidden="true"><span className="ip-step__btn" /><span className="ih-sk ih-sk--sub" /><span className="ip-step__btn" /></span>
      <span className="sr-only" role="status">Loading</span>
    </div>
  )
}

/** Draws a tab's content from the first time the tab is opened, so its chunk is not fetched before that. */
function WhenOpened({ tab, children }: { tab: string; children: ReactNode }) {
  return useTabOpened(tab) ? children : null
}
