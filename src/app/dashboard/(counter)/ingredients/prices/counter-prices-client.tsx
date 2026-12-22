"use client"

import {
  Chart,
  Note,
  PageHead,
  Section,
  useCounterTransition,
  usePageChrome,
  SubNav,
} from "@/components/counter"
import { INGREDIENT_TABS } from "@/lib/counter/nav"
import type { SectionSources } from "@/lib/counter/adapters/types"
import type { PriceSections } from "@/lib/counter/adapters/prices"
import { plainName } from "@/lib/counter/plain-names"
import { PriceRows, PricesHead } from "./prices-plain-ui"

/**
 * Price monitor: the answer, then every price that moved ranked by what it
 * costs you, not by percentage, then the three biggest as lines. See the
 * adapter for why the move is measured against a trailing median rather than
 * the previous month, and for the ingredient whose 1,005% rise is a pack read
 * wrong.
 */
export function CounterPricesClient({ sections }: { sections: SectionSources<PriceSections> }) {
  usePageChrome({
    leaf: "Price monitor",
    askSuggestions: ["What is costing me more this month?", "Which prices came down?"],
  })
  const { pending } = useCounterTransition()

  return (
    <>
      <PageHead
        title="Price monitor"
        sub="Every price that moved, ranked by what the move costs you"
      />

      {/* The design's `VIEWS` bar for this family — see `INGREDIENT_TABS` in
          `@/lib/counter/nav`. Without it these siblings are pages nothing
          links to; `.seg` is not a fidelity landmark, so it changes no count. */}
      <SubNav items={INGREDIENT_TABS} label="Ingredients" />

      <Section bare title="The figures" data={sections.headline} pending={pending}>
        {(h) => <PricesHead h={h} />}
      </Section>

      <Section
        title="What each move costs you"
        meta={() => "30 days, at what you buy now"}
        data={sections.movers}
        pending={pending}
        askAbout="what is costing me more this month"
      >
        {(m) => (
          <>
            <PriceRows m={m} />
            <Note>{m.note}</Note>
          </>
        )}
      </Section>

      <Section
        title="The three biggest, week by week"
        meta={(c) => c.meta}
        data={sections.chart}
        pending={pending}
        askAbout="which prices moved this quarter"
      >
        {(c) => (
          <>
            <Chart
              {...c.chart}
              labels={c.chart.labels.map(dayName)}
              series={c.chart.series.map((x) => ({ ...x, name: plainName(x.name) }))}
              fmt={(v) => `${v.toFixed(0)}`}
            />
            <Note>{c.note}</Note>
          </>
        )}
      </Section>
    </>
  )
}

/** "10-05" as "Oct 5". */
function dayName(mmdd: string): string {
  const [m, d] = mmdd.split("-").map(Number)
  return new Date(Date.UTC(2000, m - 1, d)).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" })
}
