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
import type { StoreLaborSections } from "@/lib/counter/adapters/labor"

/**
 * One store's Labor on the desk, composed from `P.laborstore.desk()`
 * (`docs/counter/counter-prototype.html:7671`) in the prototype's own order:
 *
 *   the store note → the strip of four → scheduled against actual →
 *   a `.split` of by-role and the leak ledger → the week day by day →
 *   twelve weeks.
 *
 * A page composes primitives and calls exactly one adapter; it never imports
 * Prisma or an action directly and never inspects `SectionData.status`.
 * `Section` is the sole state renderer, `bare` for the note and the strip,
 * which are not a `.sec` here.
 *
 * ## THIS FILE DOES NO ARITHMETIC
 *
 * Every figure, sentence, caption and verdict below is a field of the
 * adapter's payload — including the week table's last column, which is a
 * pre-formatted string and a `TagTone` the adapter decided. `/m/labor/[…]`
 * renders the same fields from the same call, so the two surfaces cannot print
 * two labour percentages for one week. The only strings this file writes are
 * chrome: the page title, the range in the subtitle, the column headings, and
 * the two chart formatters, which cannot cross the RSC boundary as functions
 * and so have to be written on this side.
 *
 * ## Four departures from the prototype, all forced by the data
 *
 * 1. **The week table's verdict column does not compare against a floor**
 *    (L-R1). `P.laborstore.desk()` prints `sp >= SPLH_FLOOR ? 'Paid for
 *    itself' : 'Under the floor'` against a `SPLH_FLOOR = 68.00` it invented.
 *    Nothing in this schema publishes a sales-per-labour-hour floor or a
 *    labour target — `adapters/overview.ts:343` ruled it, because the only
 *    candidate is the median of the store's own history, which is the figure
 *    judging itself. So the column says what the day COST against the shifts
 *    this store published for it, in dollars, and the section's own note says
 *    out loud what it is read against and what it is not. A day inside the
 *    shared `scheduleHeld()` tolerance reads "on the published schedule"
 *    rather than a dollar figure, which is the group verdict's tolerance and
 *    the schedule sentence's, not a second one invented here.
 *
 * 2. **The leak ledger is a QUEUE here, not the group page's table.** That is
 *    the prototype's own shape for this route, and it is the right one: half a
 *    `.split` cannot carry six numeric columns, and a reader on one store's
 *    page is looking at the two codes they can act on rather than at the whole
 *    ledger. The queue is `leaks.items`, which the adapter builds from the
 *    missed punches to fix first, then the LEAK rows. Short shifts (late in,
 *    left early) are not in it, and the note under it is what says so.
 *
 * 3. **The role table's Pay column stays.** The prototype has four columns
 *    (Role · Hours · Cost · Share); this keeps the group page's five, because
 *    Harri's one salaried position carries $0 and 0 hours here and a reader
 *    who could not see that it is salaried would read that row as a mistake.
 *
 * 4. **There is no staffing curve and no "needs a decision" on this route.**
 *    `StoreLaborSections` has six members and neither is one of them: both are
 *    about the schedule that has not been worked yet, both are already whole
 *    on the group page, and neither is per-store data this route could say
 *    anything new about.
 *
 * ## The caption-versus-delta trap
 *
 * Nothing here passes a `caption` to a `Figure`. `Figure` opens a `.band` on
 * `caption || reference`, so on the desk a caption with no reference renders
 * an EXTRA landmark, while `MCell` on the phone opens its band only inside
 * `reference ? … : ''` and renders NOTHING for the same prop. Every qualifier
 * in this page's strip therefore rides in the delta slot, and the adapter
 * gives each one an explicit tone — an untoned `.strip .d` is `var(--good)`,
 * which would paint "of Total Sales" green as if it were good news.
 */

/** The shapes `page.tsx` hands this island — the adapter's own, imported rather than restated. */
type CounterStoreLaborSections = SectionSources<StoreLaborSections>

/** The ⌘K palette's "Ask about Labor" group — this route's own three questions. */
const ASK_SUGGESTIONS = [
  "Which day this week cost the most against its schedule?",
  "Who clocks in early or out late at this store?",
  "Which roles carry the hours here?",
]

export function CounterStoreLaborClient({
  params: paramsString,
  storeId,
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
  /** The PATH's store — what scopes this page. There is no `?store=` here. */
  storeId: string
  stores: SwitchableStore[]
  today: Date
  sections: CounterStoreLaborSections
}) {
  const router = useRouter()
  const pathname = usePathname()
  const params = useMemo(() => new URLSearchParams(paramsString), [paramsString])
  const counterParams = useMemo(() => readCounterParams(params, today), [params, today])

  const store = stores.find((s) => s.id === storeId) ?? null
  // `page.tsx` 404s on a store the switcher does not list, so this fallback is
  // for a store list that failed to load rather than for a wrong id.
  const storeName = store ? shortStoreName(store.name) : "This store"

  /*
   * `storeId` and `storeName` are owed here and `leaf` is not.
   *
   * The layout's switcher and breadcrumb read `?store=`, and this route
   * carries none, so without the first two the switcher offers to change a
   * store it does not know is selected. `leaf: storeName` was passed for the
   * same reason and overshot: `storeName` ALREADY opens the trail — that is
   * what the first element of a Counter breadcrumb is, the scope the page is
   * drawn for — so the store was named at both ends of one trail, measured on
   * 2026-09-04 as "Mario's Downtown Location / Labor / Mario's Downtown
   * Location".
   *
   * It was passed to stop the trail reading "… / Labor / Labor", which was a real
   * fault; `Topbar` now drops a crumb that merely repeats the leaf, which
   * fixes that case at its source and leaves this page's own section name
   * standing alone.
   */
  usePageChrome({
    storeId,
    storeName,
    askSuggestions: ASK_SUGGESTIONS,
  })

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
  // The window named by its ENDS. NOT `rangeSubtitle`, which would append the
  // comparison's label: no section on this page is drawn against a comparison
  // window, and naming one in the subtitle would promise a reading that is
  // nowhere on the screen.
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

      {/* The same `VIEWS` pair as the group page, so the bar works in both
          directions. The store here is the PATH's, which is the one this page
          is about. */}
      <SubNav items={storeViewTabs("/dashboard/labor", storeId, paramsString)} label="Labor" />

      {/* Labor made plain (owner's go, 2026-11-18; mock
          https://claude.ai/artifact/Sr98ngzuijqUUhPbJNJAv4). Every figure
          below is folded underneath, unchanged. */}
      {/* The detail brought out of the fold (owner's go, 2026-11-20; mock
          https://claude.ai/artifact/VVoyXKUEykrCL6MK5K78ms): the weeks as
          sales against labor with two side by side, each day and the roles, as three
          short tabs (the owner found one scroll too long). */}
      <LaborDetail
        lead={
          <Section bare title="Labor in a sentence" data={sections.plain} pending={pending}>
            {(p) => <LaborPlainView p={p} />}
          </Section>
        }
        sections={sections}
        pending={pending}
        onWeek={(next) => push({ range: next })}
      />

    </>
  )
}
