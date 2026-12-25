"use client"

import { IntentLink as Link } from "@/components/counter/shell/intent-link"
import {
  MList,
  Note,
  Section,
  SubNav,
  useCounterTransition,
  usePageChrome,
} from "@/components/counter"
import { storesViewTabs } from "@/lib/counter/nav"
import type { SectionSources } from "@/lib/counter/adapters/types"
import type { StoreFileSections } from "@/lib/counter/adapters/stores"
import { StoreFileTop } from "@/app/dashboard/(counter)/stores/[id]/store-file-open"

/**
 * One store's file, on a phone: the same answer as the desk file, the four
 * monthly inputs and the other fixed costs to read, and one button into the
 * editor (`/m/stores/[id]/edit`, the desk's tabs in the phone shell).
 */
export function CounterPhoneStoreFileClient({
  sections,
  storeId,
  title,
}: {
  sections: SectionSources<StoreFileSections>
  title: string
  storeId: string
}) {
  // The bar at the top names this store, whatever `?store=` says.
  usePageChrome({ storeId, storeName: title })
  const { pending } = useCounterTransition()

  return (
    <>
      <SubNav items={storesViewTabs("/m/stores", storeId)} label="Stores" />

      <div>
        <h2 className="mtitle">{title}</h2>
      </div>

      <Section bare title="The figures" data={sections.head} pending={pending}>
        {(h) => <StoreFileTop data={h} />}
      </Section>

      <Section
        title="Monthly costs"
        data={sections.operating}
        pending={pending}
      >
        {(o) => (
          <>
            <MList
              rows={o.rows.map((r) => ({
                key: r.key,
                title: r.label,
                detail: r.note ?? "",
                // A blank input is said in words, never as "$—".
                value: r.value === "—" ? "Not set" : r.unitLeads ? `${r.unit}${r.value}` : `${r.value}${r.unit}`,
              }))}
            />
            <Note>
              {o.note}
            </Note>
          </>
        )}
      </Section>

      <Section
        title="Other monthly costs"
        meta={(e) => e.meta}
        data={sections.expenses}
        pending={pending}
      >
        {(e) => <MList rows={e.phoneRows} />}
      </Section>

      <Section bare title="Edit" data={sections.head} pending={pending}>
        {(h) => (
          <Link className="mbtn mbtn--primary" href={`/m/stores/${h.storeId}/edit`}>
            Change these numbers
          </Link>
        )}
      </Section>
    </>
  )
}
