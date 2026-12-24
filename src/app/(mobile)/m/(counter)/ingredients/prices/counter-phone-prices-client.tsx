"use client"

import { Note, Section, SubNav, useCounterTransition } from "@/components/counter"
import { PHONE_INGREDIENT_TABS } from "@/lib/counter/nav"
import type { SectionSources } from "@/lib/counter/adapters/types"
import type { PriceSections } from "@/lib/counter/adapters/prices"
import { PriceRows, PricesHead } from "@/app/dashboard/(counter)/ingredients/prices/prices-plain-ui"

/**
 * The price monitor, on a phone — `P.prices.phone()`.
 *
 * The desk's answer and rows, stacked: every move ranked by money, not by
 * percentage. The week-by-week lines are desk-only: three overlaid price
 * series in a phone's width is a picture rather than a reading.
 */
export function CounterPhonePricesClient({
  sections,
}: {
  sections: SectionSources<PriceSections>
}) {
  const { pending } = useCounterTransition()

  return (
    <>
      {/* The design's `VIEWS` bar, first inside `.mscroll` — which is exactly
          where `phoneFor()` puts a `.seg`. Same destinations as the desk's,
          on `/m` paths. */}
      <SubNav items={PHONE_INGREDIENT_TABS} label="Ingredients" />

      {/* The page's own NAME is a constant, so it is drawn in every state.
          Inside the section it was not: a failed headline left this phone
          page with no title at all, showing "Price monitor unavailable" where
          its name belongs. Only the sub-line needs the data. Same rule the
          desk states on /dashboard/decisions — "the head is drawn in every
          state, including before that data exists". `Section bare` emits no
          DOM of its own, so the ready-state markup is unchanged. */}
      <div>
        <h2 className="mtitle">Price monitor</h2>
        <Section bare title="Price monitor" data={sections.headline} pending={pending}>
          {(h) => (
            <p className="msub">
              Price moves are {h.saving ? "saving" : "costing"} you {h.net} a month
            </p>
          )}
        </Section>
      </div>

      <Section bare title="The figures" data={sections.headline} pending={pending}>
        {(h) => <PricesHead h={h} />}
      </Section>

      <Section title="What each move costs you" data={sections.movers} pending={pending}>
        {(m) => (
          <>
            <PriceRows m={m} />
            <Note>{m.note}</Note>
          </>
        )}
      </Section>
    </>
  )
}
