"use client"

import { useScopedHref } from "@/components/counter/shell/use-scoped-href"
import { CrewWroteLine } from "@/app/dashboard/(counter)/overview-crew-line"
import type { CrewWrote } from "@/lib/counter/adapters/unread-chats"
import { MoneyPage } from "@/app/dashboard/(counter)/money-ui"
import type { PhoneOverviewSections } from "@/lib/counter/adapters/overview"
import { IntentLink as Link } from "@/components/counter/shell/intent-link"
import { useCallback, useMemo } from "react"
import { usePathname, useRouter } from "next/navigation"
import {
  ChannelRows,
  Chart,
  CountUp,
  MHead,
  MList,
  MStrip,
  Moving,
  Section,
  StoreRows,
  useCounterTransition,
  type MListRow,
  type StoreCard,
} from "@/components/counter"
import {
  AskSheet,
} from "@/components/counter/ask"
import { PageTabs } from "@/components/counter/ui"
import { readCounterParams, writeCounterParams } from "@/lib/counter/url-state"
import { liveParams } from "@/lib/counter/live-params"
import {
  OverviewHero,
  OverviewNeeds,
  OverviewStatuses,
  OverviewStores,
} from "@/app/dashboard/(counter)/overview-plain-ui"
import { ASK_PHONE_ROUTE, askHref } from "@/lib/counter/ask-context"
import { dayCount, isoDay, rangeLabel, rangeSubtitle, rangeTitle } from "@/lib/counter/date-range"
import { count, money } from "@/lib/counter/format"
import { SALES } from "@/lib/counter/words"
import type { SectionSources } from "@/lib/counter/adapters/types"
import type {
  OverviewStoreCard,
  QueueEntry,
} from "@/lib/counter/adapters/overview"
import type { SwitchableStore } from "@/components/counter"

/**
 * Counter Overview, the phone.
 *
 * `P.overview.phone()` at line 4360 of `docs/counter/counter-prototype.html`,
 * composed in its order. The prototype renders BOTH surfaces from one `show()`
 * call — the desk and the phone are always the same page — and this file is the
 * second half of that sentence. It calls the SAME adapter the desk calls
 * (`getOverviewSections`), so no figure on this page can disagree with the same
 * figure on `/dashboard`: they are the same number, from the same rollup, read
 * through the same `SectionData`.
 *
 * ## The phone is a route, not a breakpoint
 *
 * `src/proxy.ts` redirects `/dashboard` to `/m` on a phone user agent, so
 * this — not `counter-overview-client.tsx` — is what the phone actually
 * renders, and what `npm run fidelity`'s `fidelity-mobile` project measures.
 * The plan's file list says to put the phone composition in the desk's client
 * island; that island is never reached from a phone. See the task 4 report.
 *
 * ## What the phone drops, and it is the prototype that drops it
 *
 * | Desk | Phone |
 * |---|---|
 * | `.dispatch` | — |
 * | `.headline` + two `.fig` + `.say` | one `.mhead` |
 * | `.strip` with six `.sp` sparklines | `.mstrip`, no sparklines at all |
 * | `.moving`, three cells | `.moving`, **ONE** cell |
 * | `.askbar` | `.masksheet` |
 * | `.stores` / `.stcard` | `.pstore` / `.prow` |
 * | `.drill` + `.tbl` comparison | — |
 * | Invoices + guest ratings | — |
 * | `.queue` | `.mlist` |
 *
 * **`.moving` is ONE cell, not three.** The sheet rules its cells off with
 * `border-right` and has no stacked-column rule, so three cells at 316px wrap
 * into a seamless block with rules in the middle of it. The prototype's phone
 * passes one, and the first is the one it passes — the range, which is the only
 * cell of the three that is about the page rather than about a figure that is
 * no longer on it.
 *
 * ## The controls, and where the prototype puts them
 *
 * The store selector and the date control are the phone SHELL's, not the
 * page's: the prototype puts them in `.mtop`, which sits outside `.mscroll` —
 * and therefore outside the fidelity surface, next to `.mtabs`. Nothing
 * measured this page's chrome, which is exactly how it came to be missing.
 * Until `MTop` landed, a phone-only reader could receive `?range` / `?store` /
 * `?cmp` from a desk redirect and could not change any of the three. That is a
 * functional regression, not a cosmetic gap: the editorial `MToolbar` this
 * page replaced did offer both controls.
 *
 * They write the SAME three parameters the desk writes, through the same
 * `writeCounterParams`. Driving Counter's range from `MToolbar`'s own
 * `?period=today` vocabulary instead would have put two range vocabularies on
 * one page, which is note 60's defect exactly.
 *
 * `.mtop` USED to be rendered inside this island, "until the shell is
 * Counter". It is now: `src/app/(mobile)/m/(counter)/layout.tsx` is a route
 * group holding only the four rebuilt `/m` routes, so `PhoneShell` can mount
 * `.ct-root.ct-phone`, `.mtop` and `.mscroll` once around all of them without
 * reaching the dozen editorial `/m` pages that have their own toolbar. This
 * island renders what goes INSIDE `.mscroll` and nothing else.
 */
export function CounterPhoneOverviewClient({
  params: paramsString,
  stores,
  crew,
  today,
  sections,
}: {
  /** The query string as PLAIN TEXT — a `URLSearchParams` loses its prototype crossing the RSC boundary. */
  params: string
  stores: SwitchableStore[]
  /** Crew messages not opened yet. */
  crew: CrewWrote
  today: Date
  sections: SectionSources<PhoneOverviewSections>
}) {
  const params = useMemo(() => new URLSearchParams(paramsString), [paramsString])
  const counterParams = useMemo(() => readCounterParams(params, today), [params, today])

  /*
   * This page owns no `push` of its own — the date sheet and the store picker
   * are `PhoneShell`'s (`MTop`/`MDateSheet`). `pending` is the same
   * transition either one of them starts; threaded to every `<Section>`
   * below, it is what turns a range or store change into a stale banner over
   * the last good figures instead of a blank `loading.tsx`. See
   * `counter-transition.tsx`.
   */
  const { pending, startTransition } = useCounterTransition()
  const router = useRouter()
  const scoped = useScopedHref()
  const pathname = usePathname()

  /* The week bars and the store cards pick a week or a store: the same three
     parameters the shell's own date sheet and store picker write. */
  const push = useCallback(
    (next: Parameters<typeof writeCounterParams>[1]) => {
      const qs = writeCounterParams(liveParams(params), next).toString()
      startTransition(() => {
        router.push(qs ? `${pathname}?${qs}` : pathname, { scroll: false })
      })
    },
    [params, pathname, router, startTransition],
  )

  const { range, comparisonId } = counterParams
  const selectedStore = stores.find((s) => s.id === counterParams.storeId) ?? null
  const windowLabel = rangeLabel(range, "custom")
  const comparing = comparisonId !== "none"
  const days = dayCount(range)

  /*
   * The `.masksheet`'s two chips, each carrying its own question to `/m/ask`.
   * `origin` is this route's own path — `describeAskContext` resolves it back
   * through the desk's nav strings, so the answer's scope sentence says
   * "Answering about Overview" rather than naming no page at all.
   */
  const askSuggestions = useMemo(
    () =>
      [
        "Why is food cost where it is?",
        comparing ? "What changed?" : "What moved this range?",
      ].map((question) => ({
        question,
        href: askHref({ question, params, origin: "/m", route: ASK_PHONE_ROUTE }),
      })),
    [comparing, params],
  )

  /**
   * A store's row and the panel it opens. The panel is built here rather than
   * in the adapter for the same reason the desk builds it in its own island: a
   * `ReactNode` cannot cross the RSC boundary. Every figure inside it came from
   * the adapter already.
   *
   * BOTH destinations are the phone's. `/m/pnl/{id}` always was; the store
   * file is one now. This comment used to say mobile had no store file —
   * "deleted in the bloat cull" — and justified sending a phone reader to
   * `/dashboard/stores/{id}` on the grounds that a desktop page a phone
   * renders wide beats a 404. That was true when it was written and stopped
   * being true when `/m/stores/[id]` landed: that page's own docblock says
   * "until now that button pointed at /dashboard/stores/<id> because there was
   * nowhere else for it to go". The phone Stores LIST was moved over then;
   * these two buttons on the Overview were missed.
   *
   * A bare `.btn` to a desk path gave a reader tapping "Open the store page"
   * on a phone a desk page with no warning. Every desk page now has a phone
   * page (see `src/lib/phone-routes.ts`), so a phone link stays on `/m`.
   */
  const toRow = (c: OverviewStoreCard): StoreCard => {
    if (c.kind === "pre_open") {
      return {
        ...c,
        panel: (
          <ChannelRows
            caption={`${c.name} is not open yet`}
            rows={[]}
            footer={
              c.missingFromFile.length === 0
                ? "Its store page is complete. Nothing here will be counted until it opens."
                : `Its store page is still missing ${c.missingFromFile.join(", ").toLowerCase()}.`
            }
            actions={
              <Link className="btn" href={`/m/stores/${c.id}`}>
                Open the store page
              </Link>
            }
          />
        ),
      }
    }
    return {
      ...c,
      panel: (
        <ChannelRows
          caption={`Where ${c.name}'s ${money(c.grossSales)} came from · ${windowLabel}`}
          rows={c.channels}
          footer={
            c.channels.length === 0
              ? "No sales in these dates."
              : `${count(c.orders)} orders across ${c.channels.length} channels.`
          }
          actions={
            <>
            <Link className="btn" href={scoped(`/dashboard/pnl?store=${encodeURIComponent(c.id)}`)}>
              Open this store&rsquo;s P&amp;L
            </Link>
            <Link className="btn" href={`/m/stores/${c.id}`}>
              Open the store page
            </Link>
          </>
        }
      />
    ),
  }
}

/** `QueueEntry` -> one `.mli`. The lead figure is the row's right-hand value. */
const toListRow = (e: QueueEntry): MListRow => ({
  key: e.key,
  title: e.title,
  detail: e.body,
  value: e.lead,
  note: e.unit,
  href: e.href ? scoped(e.href) : undefined,
})

return (
  /*
   * A FRAGMENT. `.ct-root.ct-phone`, `.mtop` and `.mscroll` are
   * `src/app/(mobile)/m/(counter)/layout.tsx`'s now — this island's own
   * comment used to say "it moves to the shell the day the shell is
   * Counter", and a `(counter)` route group is that shell. What is rendered
   * here is what goes INSIDE `.mscroll`, which is exactly what it was
   * before.
   */
  <>
      <div>
        <h2 className="mtitle">{rangeTitle(range)}</h2>
        <p className="msub">
          {rangeSubtitle(selectedStore?.name ?? "All stores", range, comparisonId)}
        </p>
      </div>

      {/* The Overview made plain, stacked: the same blocks the desk renders,
          in the same order (mock https://claude.ai/artifact/8ZrnRsGAYWc2WV6tg6wb5D).
          What the phone said before sits in named tabs beside it (DESIGN.md "Page layout"). */}
      <MoneyPage>
      <CrewWroteLine crew={crew} />
      <PageTabs
        label="Overview views"
        tabs={[
          {
            key: "summary",
            label: "Summary",
            content: (
              <>
                <Section bare title="How the period went" data={sections.plain} pending={pending}>
                  {(o) => (
                    <div className="cu-stack">
                      <OverviewHero o={o} range={range} onWeek={(r) => push({ range: r })} />
                      <OverviewStatuses o={o} />
                      <OverviewStores o={o} day={isoDay(range.end < today ? range.end : today)} onStore={(id) => push({ storeId: id })} />
                    </div>
                  )}
                </Section>

                <Section bare title="Where sales came from" data={sections.channels} pending={pending}>
                  {(mix) => (
                    <ChannelRows
                      caption={`Where sales came from · ${windowLabel}`}
                      rows={mix.map((c) => ({ id: c.channel, net: c.net, orders: c.orders, commission: c.commission, ticket: c.ticket }))}
                      footer={mix.length === 0 ? "No sales in these dates." : undefined}
                    />
                  )}
                </Section>

                <Section bare title="Needs you" data={sections.plain} pending={pending}>
                  {(o) => <OverviewNeeds o={o} />}
                </Section>
              </>
            ),
          },
          {
            key: "trends",
            label: "Trends",
            content: (
              <>
                {/* The whole head block, as one figure and one sentence. Two sections
                    that fail independently: the figure is the sales rollup, the sentence
                    is the verdict derived across every figure on the page. */}
                <Section bare title={SALES} data={sections.sales} pending={pending}>
                  {(d) => (
                    <MHead
                      label={days === 1 ? SALES : `${SALES} · ${count(days)} days`}
                      // Counts up to the rollup's number, as the desk's head figure does
                      // — one system at two sizes.
                      value={<CountUp value={d.grossSales} format={(v) => money(v)} />}
                      // Only when a comparison is on: with it off the string is "no
                      // comparison set", which is what `.msub` above already says.
                      //
                      // The tone is the adapter's, and it is the reason `.mhead .d`
                      // needed correcting at all — the sheet paints it `var(--good)`
                      // unclassed, so before this a fall printed its ▼ in the colour of
                      // a rise on this surface exactly as it did on the desk.
                      delta={comparing ? d.comparison : undefined}
                      deltaTone={comparing ? d.comparisonTone : undefined}
                      note={
                        <Section bare title="The verdict" data={sections.verdict} pending={pending}>
                          {(v) => (
                            <p>
                              <b>{v.headline}</b> {v.body}
                            </p>
                          )}
                        </Section>
                      }
                    />
                  )}
                </Section>

                <Section bare title="The figures" data={sections.strip} pending={pending}>
                  {(cells) => <MStrip cells={cells} />}
                </Section>

                {/* ONE cell. See the module note. */}
                <Section bare title="Still moving" data={sections.moving} pending={pending}>
                  {(cells) => <Moving cells={cells.slice(0, 1)} />}
                </Section>

                {/* `h` and `ticks` are the prototype's own phone values (108 and 104,
                    both tickless): the axis row is what a 316px chart cannot afford, and
                    the reading is on the tooltip either way. */}
                <Section title={SALES} meta={windowLabel} data={sections.salesChart} pending={pending} askAbout="sales over this range">
                  {(spec) => <Chart {...spec} h={108} ticks={false} fmt={(v) => money(v)} />}
                </Section>

                <Section
                  title="Sales per labor hour"
                  pending={pending}
                  meta={windowLabel}
                  data={sections.splhChart}
                  askAbout="sales per labor hour"
                >
                  {(spec) => (
                    <Chart {...spec} h={104} ticks={false} fmt={(v) => money(v, { cents: true })} />
                  )}
                </Section>
              </>
            ),
          },
          {
            key: "stores",
            label: "Stores",
            content: (
              <>
                <Section title="Per store" meta="tap for where the money came from" data={sections.stores} pending={pending}>
                  {(cards) => (
                    <StoreRows
                      stores={cards.map(toRow)}
                      /* The selected store's row, or the first trading one — "tap for
                         where the money came from" is what this section is for, and a
                         page of shut drawers answers nothing. */
                      defaultOpenId={counterParams.storeId ?? cards.find((c) => c.kind === "trading")?.id}
                    />
                  )}
                </Section>
              </>
            ),
          },
          {
            key: "checks",
            label: "Alerts",
            content: (
              <>
                <Section
                  title="What needs you"
                  meta={(items) => String(items.length)}
                  data={sections.needsYou}
                  pending={pending}
                >
                  {(items) => <MList rows={items.map(toListRow)} />}
                </Section>
              </>
            ),
          },
        ]}
      />
      {/*
        No state: a store that is not trading is still a store you can ask
        about. It points at Ask with the store and the window carried.
      */}
      <AskSheet
        prompt={`Ask about ${days === 1 ? "today" : "this range"}`}
        href={askHref({ question: "", params, origin: "/m", route: ASK_PHONE_ROUTE })}
        suggestions={askSuggestions}
      />
      </MoneyPage>

    </>
  )
}
