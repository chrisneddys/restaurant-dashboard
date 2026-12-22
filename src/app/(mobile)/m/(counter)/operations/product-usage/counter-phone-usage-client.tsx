"use client"

import { Queue, Section, SubNav, useCounterTransition } from "@/components/counter"
import { PHONE_USAGE_TABS } from "@/lib/counter/nav"
import { phoneHref } from "@/lib/phone-routes"
import type { SectionSources } from "@/lib/counter/adapters/types"
import type { ProductUsageSections } from "@/lib/counter/adapters/product-usage"
import { UsageHead, UsageRows } from "@/app/dashboard/(counter)/operations/product-usage/usage-plain-ui"

/**
 * Product usage, on a phone: the desk's answer, rows and to-do list, stacked.
 *
 * The day-by-day lines are desk-only: the two are not meant to track each
 * other (purchases land on delivery days), and a chart whose reading depends
 * on a paragraph under it is the wrong thing to put on a phone.
 */
export function CounterPhoneUsageClient({
  sections,
}: {
  sections: SectionSources<ProductUsageSections>
}) {
  const { pending } = useCounterTransition()

  return (
    <>
      {/* `P.usage`'s own three tabs, first inside `.mscroll` — the position
          every other phone `.seg` takes. The desk has drawn these since the
          page was built and the phone drew nothing, so two of the three
          destinations the labels promise were unreachable from here. */}
      <SubNav items={PHONE_USAGE_TABS} label="Product usage" />

      {/* The page's own NAME is a constant, so it is drawn in every state.
          Inside the section it was not: a failed headline left this phone
          page with no title at all, showing "Product usage unavailable" where
          its name belongs. Only the sub-line needs the data. Same rule the
          desk states on /dashboard/decisions — "the head is drawn in every
          state, including before that data exists". `Section bare` emits no
          DOM of its own, so the ready-state markup is unchanged. */}
      <div>
        <h2 className="mtitle">Product usage</h2>
        <Section bare title="Product usage" data={sections.headline} pending={pending}>
          {(h) => (
            <p className="msub">
              {h.cells[0].value} used · {h.cells[1].value} bought
            </p>
          )}
        </Section>
      </div>

      <Section bare title="The figures" data={sections.headline} pending={pending}>
        {(h) => <UsageHead h={h} />}
      </Section>

      <Section title="Biggest gaps" data={sections.variance} pending={pending}>
        {(v) => <UsageRows v={v} />}
      </Section>

      <Section title="What to do" meta={(w) => w.meta} data={sections.work} pending={pending}>
        {(w) => <Queue items={w.items.map((i) => (i.href ? { ...i, href: phoneHref(i.href) } : i))} />}
      </Section>
    </>
  )
}
