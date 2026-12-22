"use client"

import { IntentLink as Link } from "@/components/counter/shell/intent-link"
import { phoneHref } from "@/lib/phone-routes"

import { Section, SubNav, useCounterTransition } from "@/components/counter"
import { storesViewTabs } from "@/lib/counter/nav"
import type { SectionSources } from "@/lib/counter/adapters/types"
import type { StoresSections } from "@/lib/counter/adapters/stores"
import { StoreColumns, StoresAnswer } from "@/app/dashboard/(counter)/stores/stores-open"

/**
 * Stores, on a phone: the desk page's answer and store columns (stacked by
 * their own width), then one button to add a store.
 */
export function CounterPhoneStoresClient({
  sections,
  storeId,
}: {
  sections: SectionSources<StoresSections>
  storeId: string | null
}) {
  const { pending } = useCounterTransition()

  return (
    <>
      {/* `VIEWS.stores` — see `storesViewTabs` in `nav.ts`. This bar is how
          the design reaches the create form and the store file, and the phone
          drew none of it: nothing in the product linked to `/m/stores/new`, so
          a page that exists was reachable only by typing its URL. */}
      <SubNav items={storesViewTabs("/m/stores", storeId)} label="Stores" />

      {/* The name is a constant, so it is drawn whatever the sections do. */}
      <div>
        <h2 className="mtitle">Stores</h2>
      </div>

      <Section bare title="The figures" data={sections.headline} pending={pending}>
        {(h) => <StoresAnswer data={h} />}
      </Section>

      <Section title="Your stores" data={sections.table} pending={pending}>
        {(t) => (
          <div className="st-list">
            <StoreColumns data={t} />
          </div>
        )}
      </Section>

      <Section bare title="Open a store file" data={sections.table} pending={pending}>
        {(t) =>
          t.primary ? (
            <Link className="mbtn mbtn--primary" href={phoneHref(t.primary.href)}>
              {t.primary.label}
            </Link>
          ) : null
        }
      </Section>
    </>
  )
}
