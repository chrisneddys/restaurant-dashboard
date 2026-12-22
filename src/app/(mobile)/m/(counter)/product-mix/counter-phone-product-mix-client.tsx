"use client"

import { useMemo } from "react"
import { Chart, MStrip, Section, useCounterTransition, SubNav } from "@/components/counter"
import { PHONE_MENU_TABS } from "@/lib/counter/nav"
import { readCounterParams } from "@/lib/counter/url-state"
import { rangeLabel } from "@/lib/counter/date-range"
import type { ProductMixSections } from "@/lib/counter/adapters/product-mix"
import type { MixChannelSections } from "@/lib/counter/adapters/product-mix-channels"
import type { SectionSources } from "@/lib/counter/adapters/types"
import { PageTabs } from "@/components/counter/ui"
import { MixPlainView } from "@/app/dashboard/(counter)/product-mix/mix-plain-ui"
import { MixChannelsView } from "@/app/dashboard/(counter)/product-mix/mix-channels-ui"

/**
 * Product mix, on a phone — `P.productmix.phone()`
 * (`docs/counter/counter-prototype.html:6295`): the title, a two-cell strip,
 * units by item, and what each channel sold.
 *
 * The mix table and the margin bridge are both desk-only, which is where the
 * prototype stops. The bridge in particular should not come here: five lines
 * of arithmetic whose whole point is a caveat about the ORDER they are
 * computed in does not survive 390px, and a bridge shown without that caveat
 * reads as an accounting identity rather than one of six possible splits.
 *
 * `sections.table` is still handed to this surface and deliberately unused —
 * it is one query with the rest, so nothing is fetched for it, and the phone
 * choosing fewer sections than the desk is the pattern every other Counter
 * phone route follows.
 */
export function CounterPhoneProductMixClient({
  params: paramsString,
  today,
  sections,
}: {
  /** The query string as PLAIN TEXT — a `URLSearchParams` loses its prototype crossing the RSC boundary. */
  params: string
  today: Date
  sections: SectionSources<ProductMixSections & MixChannelSections>
}) {
  const params = useMemo(() => new URLSearchParams(paramsString), [paramsString])
  const counterParams = useMemo(() => readCounterParams(params, today), [params, today])

  const { pending } = useCounterTransition()
  const windowLabel = rangeLabel(counterParams.range, "custom")

  return (
    <>
      {/* The design's `VIEWS` bar, first inside `.mscroll` — which is exactly
          where `phoneFor()` puts a `.seg`. Same destinations as the desk's,
          on `/m` paths. */}
      <SubNav items={PHONE_MENU_TABS} label="Menu" />

      <div>
        <h2 className="mtitle">Product mix</h2>
        <p className="msub">{windowLabel}</p>
      </div>

      <PageTabs
        label="Product mix views"
        tabs={[
          {
            key: "summary",
            label: "Summary",
            content: (
              <>
                <Section bare title="Product mix in a sentence" data={sections.plain} pending={pending}>
                  {(p) => <MixPlainView p={p} />}
                </Section>
              </>
            ),
          },
          {
            key: "units",
            label: "Units",
            content: (
              <>
                <Section bare title="The figures" data={sections.headline} pending={pending}>
                  {(h) => <MStrip cells={h.phoneCells} />}
                </Section>

                <Section
                  title="Units by item"
                  meta={() => windowLabel}
                  data={sections.units}
                  pending={pending}
                >
                  {(u) => <Chart {...u.phoneChart} />}
                </Section>
              </>
            ),
          },
          {
            key: "channels",
            label: "By channel",
            content: (
              <Section bare title="By channel" data={sections.channels} pending={pending}>
                {(c) => <MixChannelsView c={c} />}
              </Section>
            ),
          },
        ]}
      />
    </>
  )
}
