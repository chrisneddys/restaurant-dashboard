"use client"

import { shortStoreName } from "@/lib/checks/names"
import { LaborPlainView } from "@/app/dashboard/(counter)/labor/labor-plain-ui"
import { LaborDetail } from "@/app/dashboard/(counter)/labor/labor-summary-ui"
import { useCallback, useMemo } from "react"
import { usePathname, useRouter } from "next/navigation"
import {
  DateControl,
  PageHead,
  Section,
  useCounterTransition,
  usePageChrome,
  type SwitchableStore,
  SubNav,
} from "@/components/counter"
import { storeViewTabs } from "@/lib/counter/nav"
import { readCounterParams, writeCounterParams } from "@/lib/counter/url-state"
import { liveParams } from "@/lib/counter/live-params"
import { rangeLabel } from "@/lib/counter/date-range"
import type { SectionSources } from "@/lib/counter/adapters/types"
import type { LaborSections } from "@/lib/counter/adapters/labor"

/**
 * Counter Labor on the desk, composed from `P.labor.desk()`
 * (`docs/counter/counter-prototype.html:5528`) in the prototype's own order:
 *
 *   headBlock → strip → the week day by day → scheduled against actual →
 *   the staffing curve → a `.split` of by-role and the leak ledger →
 *   needs a decision → twelve weeks.
 *
 * A page composes primitives and calls exactly one adapter; it never imports
 * Prisma or an action directly and never inspects `SectionData.status`.
 * `Section` is the sole state renderer, `bare` for the head figures and the
 * strip, which are not `.sec`s here.
 *
 * ## THIS FILE DOES NO ARITHMETIC
 *
 * Every figure, caption, sentence and note below is a field of the adapter's
 * payload. `/m/labor` renders the same fields from the same call, so the two
 * surfaces cannot print two labour percentages for one week. The only strings
 * this file writes are chrome — the page title, the range in the subtitle, the
 * column headings, and the three chart formatters, which cannot cross the RSC
 * boundary as functions and so have to be written on this side.
 *
 * ## Four departures from the prototype, all forced by the data
 *
 * 1. **The strip is FIVE cells, not six** (L-R3). "With salaried" is dropped:
 *    `Store.fixedMonthlyLabor` is 0 and Harri's only salaried position carries
 *    $0 and 0 hours, so the cell would print the identical percentage to the
 *    one beside it. `Strip` sizes itself from `cells.length`, so this is a
 *    shorter strip, not a sixth box reading "—".
 *
 * 2. **Nothing on this page is judged against a labour floor** (L-R1). The
 *    prototype leans on a `SPLH_FLOOR = 68.00` it invented: its week strip
 *    paints `is-hit`/`is-miss` cells, its sentence names the one day "under the
 *    floor", and its twelve-week chart draws a `rule` at the top of a band.
 *    Nothing in this schema publishes an SPLH floor or a labour target, and
 *    `SplhPoint.targetSplh` is the median of the store's own history — the
 *    figure judging itself. So the week strip is `WeekStrip`, which cannot emit
 *    a verdict class at all (see its docblock), the trend `ChartSpec` carries
 *    no `rule`, and every sentence here says what a day COST rather than
 *    whether it passed. What IS judged is the schedule the store published for
 *    itself, and the copy that does it says so.
 *
 * 3. **Overtime is DOLLARS** (L-R4). There is no overtime-hours column
 *    anywhere in this schema, so the prototype's "3.5 h · one person" cannot be
 *    answered. The cell prints the premium pay and its delta says why.
 *
 * 4. **The staffing curve draws two SHAPES, not two levels.** We have people on
 *    one side and forecast ORDERS on the other, and converting between them
 *    would require a productivity standard nobody published — L-R1 again in a
 *    new costume. Both series are drawn against their own peak, the counts are
 *    in each hour's own tooltip, and the section's `meta` says so; hence
 *    `PEAK_SHARE` below rather than the prototype's `v + ' people'`.
 *
 * ## The caption-versus-delta trap
 *
 * Nothing here passes a `caption` to a `Figure`. `Figure` opens a `.band` on
 * `caption || reference`, so on the desk a caption with no reference renders an
 * EXTRA landmark, while `MCell` on the phone opens its band only inside
 * `reference ? … : ''` and renders NOTHING for the same prop. Every qualifier
 * on this page therefore rides in the delta slot, and the adapter gives each
 * one an explicit tone — an untoned `.strip .d` is `var(--good)`, which would
 * paint "premium pay · no hours column exists" green as if it were good news.
 */

/** The shapes `page.tsx` hands this island — the adapter's own, imported rather than restated. */
type CounterLaborSections = SectionSources<LaborSections>

/** The ⌘K palette's "Ask about Labor" group. Module-level, so the shell is not
 *  republished on every render of this page. */
const ASK_SUGGESTIONS = [
  "Did we work more hours than we published?",
  "Who clocked in early or out late this week?",
  "When does the schedule run out?",
]

export function CounterLaborClient({
  params: paramsString,
  stores,
  today,
  sections,
}: {
  /**
   * The query string this page was rendered for, as PLAIN TEXT — not a
   * `URLSearchParams` instance. Props cross the RSC boundary as plain
   * serialisable values only; an instance arrives on the client with its
   * prototype stripped.
   */
  params: string
  stores: SwitchableStore[]
  today: Date
  sections: CounterLaborSections
}) {
  const router = useRouter()
  const pathname = usePathname()
  const params = useMemo(() => new URLSearchParams(paramsString), [paramsString])
  const counterParams = useMemo(() => readCounterParams(params, today), [params, today])

  usePageChrome({ askSuggestions: ASK_SUGGESTIONS })

  // The ONE transition shared with `AppShell`'s own store switcher, so a store
  // change from the rail and a range change from the date control mark the
  // same `stale`.
  const { pending, startTransition } = useCounterTransition()

  const push = useCallback(
    (next: Parameters<typeof writeCounterParams>[1]) => {
      const qs = writeCounterParams(liveParams(params), next).toString()
      startTransition(() => {
        router.push(qs ? `${pathname}?${qs}` : pathname, { scroll: false })
      })
    },
    [params, pathname, router, startTransition],
  )

  const { range, presetId, comparisonId } = counterParams
  const selectedStore = stores.find((s) => s.id === counterParams.storeId) ?? null
  const storeName = selectedStore ? shortStoreName(selectedStore.name) : "All stores"
  // The window named by its ENDS, as every other Counter page names it. NOT
  // `rangeSubtitle`, which would append the comparison's label: no section on
  // this page is drawn against a comparison window, and naming one in the
  // subtitle would promise a reading that is nowhere on the screen.
  const windowLabel = rangeLabel(range, "custom")

  return (
    /* A FRAGMENT: the rail, the topbar, the store switcher and the ⌘K surface
       belong to `(counter)/layout.tsx`. */
    <>
      <PageHead title="Labor" sub={`${storeName} · ${windowLabel}`}>
        <DateControl
          presetId={presetId}
          comparisonId={comparisonId}
          range={range}
          onPreset={(id) => push({ presetId: id })}
          onComparison={(id) => push({ comparisonId: id })}
          onRange={(next) => push({ range: next })}
        />
      </PageHead>

      {/* `VIEWS`'s group/store pair — see `storeViewTabs`. "One store" appears
          only once a store is picked, which is the design's own sequence. */}
      <SubNav items={storeViewTabs("/dashboard/labor", counterParams.storeId, paramsString)} label="Labor" />

      {/* Labor made plain (owner's go, 2026-11-18; mock
          https://claude.ai/artifact/Sr98ngzuijqUUhPbJNJAv4). Every figure
          below is folded underneath, unchanged. */}
      {/* The detail brought out of the fold (owner's go, 2026-11-20; mock
          https://claude.ai/artifact/VVoyXKUEykrCL6MK5K78ms): the weeks as
          sales against labor with two side by side, each day, the stores and the roles,
          as three short tabs (the owner found one scroll too long). */}
      <LaborDetail
        lead={
          <Section bare title="Labor in a sentence" data={sections.plain} pending={pending}>
            {(p) => <LaborPlainView p={p} />}
          </Section>
        }
        sections={sections}
        pending={pending}
        onWeek={(next) => push({ range: next })}
        onStore={(id) => push({ storeId: id })}
      />

    </>
  )
}
