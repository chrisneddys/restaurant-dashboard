"use client"

import { IntentLink as Link } from "@/components/counter/shell/intent-link"

import {
  Note,
  PageHead,
  Queue,
  Section,
  SubNav,
  useCounterTransition,
  usePageChrome,
} from "@/components/counter"
import { storesViewTabs } from "@/lib/counter/nav"
import type { SectionSources } from "@/lib/counter/adapters/types"
import type { StoresSections } from "@/lib/counter/adapters/stores"
import { StoreColumns, StoresAnswer } from "./stores-open"

/**
 * Stores: what they cost a month, then one open column per store, then the
 * worklist.
 *
 * No `DateControl`: these are standing inputs, and a date range cannot narrow
 * a rent.
 *
 * "New store" is a button in the head, outside every section, so an account
 * with no stores (where every section is empty) still has its way in. The
 * form it opens says which fields it needs.
 */
const ASK_SUGGESTIONS = [
  "Which stores have no rent on file?",
  "What commission rates am I using?",
  "What does each store carry in fixed cost?",
]

export function CounterStoresClient({
  sections,
  storeId,
}: {
  sections: SectionSources<StoresSections>
  storeId: string | null
}) {
  usePageChrome({ askSuggestions: ASK_SUGGESTIONS })
  const { pending } = useCounterTransition()

  return (
    <>
      <PageHead title="Stores" sub="Rent, fixed costs, app commissions and targets, store by store">
        <Link className="btn btn--primary" href="/dashboard/stores/new">
          New store
        </Link>
      </PageHead>

      <SubNav items={storesViewTabs("/dashboard/stores", storeId)} label="Stores" />

      <Section bare title="The figures" data={sections.headline} pending={pending}>
        {(h) => <StoresAnswer data={h} />}
      </Section>

      <Section
        title="Your stores"
        data={sections.table}
        pending={pending}
        askAbout="what commission rates am I using"
      >
        {(t) => (
          <div className="st-list">
            <StoreColumns data={t} />
            <Note flush>{t.note}</Note>
          </div>
        )}
      </Section>

      <Section
        fold="closed"
        title="Needs you"
        meta={(w) => w.meta}
        data={sections.work}
        pending={pending}
        askAbout="which stores have no rent on file"
      >
        {(w) => <Queue items={w.items} />}
      </Section>
    </>
  )
}
