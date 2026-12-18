"use client"

import Link from "next/link"

import { MList, MStrip, Note, Section, useCounterTransition } from "@/components/counter"
import { CountHead } from "@/app/dashboard/(counter)/count/count-ui"
import type { SectionSources } from "@/lib/counter/adapters/types"
import type { StockCountsSections } from "@/lib/counter/adapters/stock-counts"

/**
 * Stock counts, on a phone — `P.counts.phone()`.
 *
 * The prototype ends in a primary "Resume the count" button. There is nothing
 * to resume that a phone should resume: the two open sessions have been open
 * since May, and a button that reopens a four-month-old count as if it were
 * this evening's work is the wrong offer. The list carries the sessions; the
 * variance section is desk-only, because it is an explanation rather than a
 * figure.
 */
export function CounterPhoneCountsClient({
  sections,
}: {
  sections: SectionSources<StockCountsSections>
}) {
  const { pending } = useCounterTransition()

  return (
    <>
      {/* The same head as every Inventory screen: ‹ back to Inventory's home
          beside the title (#395). The name is a constant, so it is drawn in
          every state; only the "Last inventory" line needs the data. */}
      <CountHead title="Past inventories" sub="Every inventory, open and finished." />
      <Section bare title="Past inventories" data={sections.headline} pending={pending}>
        {(h) => (
          <p className="msub">
            Last inventory {h.cells[0].value} · {h.cells[0].delta}
          </p>
        )}
      </Section>

      <Section bare title="The figures" data={sections.headline} pending={pending}>
        {(h) => <MStrip cells={h.phoneCells} />}
      </Section>

      <Section title="Each inventory" meta={(s) => s.meta} data={sections.sessions} pending={pending}>
        {(s) => (
          <>
            <MList rows={s.phoneRows} />
            <Note>
              {s.note}
            </Note>
          </>
        )}
      </Section>

      {/* `P.counts.phone()`'s closing `.mbtn`. It resumes the open count
          rather than starting one — `progressOf` already decides which, and
          the desk button reads the same field. With nothing open it links to
          the wizard instead, because a phone that cannot start a count is a
          phone that cannot count. */}
      <Section bare title="Resume" data={sections.progress} pending={pending}>
        {(p) => (
          <Link
            className="mbtn mbtn--primary"
            href={p.href ?? "/m/count/walk"}
          >
            {p.href ? "Carry on the inventory" : "Start an inventory"}
          </Link>
        )}
      </Section>
    </>
  )
}
