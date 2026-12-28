"use client"

import { useScopedHref } from "@/components/counter/shell/use-scoped-href"
import {
  Answer,
  Freshness,
  BigNumber,
  BigNumbers,
  ButtonLink,
  ButtonRow,
  Card,
  NeedsYou,
  Status,
  Statuses,
  StoreCard,
  StoreCardGrid,
  WeekBars,
  type StatusTone,
} from "@/components/counter/ui"
import { count, money, moneyCompact, pct, perDollar, plural } from "@/lib/counter/format"
import { APP_FEES, KEPT, SALES } from "@/lib/counter/words"
import { isoDay, readWeekWindow, type DateRange } from "@/lib/counter/date-range"
import { storeDayHref } from "@/lib/counter/links"
import type { OverviewPlain, OverviewTone } from "@/lib/counter/overview-plain"

/**
 * The Overview "made plain", shared by the desk and the phone so the two say
 * the same thing in the same words (mock
 * https://claude.ai/artifact/8ZrnRsGAYWc2WV6tg6wb5D). Built only from the
 * shared blocks; every figure arrives formatted-ready from
 * `overview-plain.ts`, which reads the P&L's own calculation.
 */

const TONE: Record<OverviewTone, StatusTone> = { good: "good", warn: "warn", bad: "bad" }

const signedMoney = (v: number) => `${v >= 0 ? "+" : "−"}${money(Math.abs(v))}`
const signedPct = (v: number) => `${v >= 0 ? "+" : "−"}${pct(Math.abs(v))}`

/** The sentence, sales and kept, and the last eight weeks of sales as the week picker. */
export function OverviewHero({
  o,
  range,
  onWeek,
}: {
  o: OverviewPlain
  range: DateRange
  onWeek: (range: DateRange) => void
}) {
  const href = useScopedHref()
  const v = o.salesVs
  return (
    <>
      <Card label="How the period went">
        <Answer>{o.sentence}</Answer>
        <Freshness />
        <BigNumbers>
          <BigNumber
            label={SALES}
            value={money(o.sales)}
            vs={
              v
                ? {
                    change: `${v.amount >= 0 ? "▲" : "▼"} ${signedMoney(v.amount)}${v.pct === null ? "" : ` · ${signedPct(v.pct)}`}`,
                    tone: v.amount >= 0 ? "up" : "down",
                    against: `vs ${v.label}`,
                  }
                : { change: "", tone: "flat", against: o.compareNote ? "compared once the day is finished" : "no earlier period to compare" }
            }
          />
          <BigNumber
            label={KEPT}
            value={o.sales > 0 ? money(o.kept) : null}
            atMost={o.sales > 0 && o.keptAtMost !== null}
            sub={o.sales > 0 ? `${pct(o.keptPct)} of sales` : undefined}
            missing={o.sales > 0 ? (o.keptNote ?? undefined) : undefined}
          />
        </BigNumbers>
        <ButtonRow>
          <ButtonLink href={href("/dashboard/pnl")}>Open P&amp;L</ButtonLink>
        </ButtonRow>
      </Card>
      <WeekBars
        title={`Sales, last ${o.weeks.length} weeks · tap a week`}
        weeks={o.weeks.map((w) => ({
          key: w.window.start,
          label: w.running ? "so far" : w.label,
          value: w.sales,
          top: w.sales > 0 ? moneyCompact(w.sales) : "—",
          selected: w.window.start === isoDay(range.start) && w.window.end === isoDay(range.end),
          ariaLabel: `Week of ${w.label}${w.running ? ", so far" : ""}: sales ${money(w.sales)}`,
        }))}
        onPick={(key) => {
          const w = o.weeks.find((x) => x.window.start === key)
          if (!w) return
          const r = readWeekWindow(w.window)
          onWeek({ start: r.start, end: r.end })
        }}
      />
    </>
  )
}

export function OverviewStatuses({ o }: { o: OverviewPlain }) {
  if (o.statuses.length === 0) return null
  return (
    <Statuses>
      {o.statuses.map((s) => (
        <Status key={s.text} tone={TONE[s.tone]}>
          {s.text}
        </Status>
      ))}
    </Statuses>
  )
}

const ofDollar = (v: number | null) => (v === null ? "—" : `${perDollar(v)} of each dollar`)

/**
 * One card per store: sales, the change, orders and labor. A store that sold
 * opens in place for what it kept and where the rest went, so two stores can
 * be read side by side before the page is narrowed to one.
 */
export function OverviewStores({ o, day, onStore }: { o: OverviewPlain; /** The last day on screen, which each store's day opens on. */ day: string; onStore: (storeId: string) => void }) {
  const href = useScopedHref()
  if (o.stores.length === 0) return null
  return (
    <StoreCardGrid>
      {o.stores.map((s) => (
        <StoreCard
          key={s.storeId}
          name={s.name}
          onClick={() => onStore(s.storeId)}
          status={
            s.sales <= 0
              ? { tone: "off", label: "No sales" }
              : s.salesChange === null
                ? { tone: "off", label: "Nothing to compare" }
                : s.salesChangePct === null
                  ? s.salesChange >= 0
                    ? { tone: "good", label: `▲ ${signedMoney(s.salesChange)}` }
                    : { tone: "bad", label: `▼ ${signedMoney(s.salesChange)}` }
                  : s.salesChangePct >= 0
                    ? { tone: "good", label: `▲ ${pct(s.salesChangePct)}` }
                    : { tone: "bad", label: `▼ ${pct(Math.abs(s.salesChangePct))}` }
          }
          figures={[
            { label: SALES, value: money(s.sales) },
            { label: "Orders", value: s.orders === null ? "—" : count(s.orders) },
            {
              label: "Labor per dollar",
              value: s.laborMissingDays > 0 ? `${plural(s.laborMissingDays, "day")} missing` : perDollar(s.laborPct),
            },
          ]}
          more={
            s.sales > 0
              ? [
                  {
                    label: KEPT,
                    value:
                      `${s.keptAtMost ? "at most " : ""}${money(s.kept)}` +
                      (s.keptPct === null ? "" : ` · ${ofDollar(s.keptPct)}`),
                  },
                  { label: "Food", value: ofDollar(s.foodShare) },
                  { label: APP_FEES, value: ofDollar(s.feesShare) },
                ]
              : undefined
          }
          moreAction={`Show only ${s.name}`}
          also={{ label: `${s.name}’s day`, href: href(storeDayHref(s.storeId, day)) }}
        />
      ))}
    </StoreCardGrid>
  )
}

/** Needs you in a few groups, folded by default (owner, 2026-11-03), one button each. */
export function OverviewNeeds({ o }: { o: OverviewPlain }) {
  const href = useScopedHref()
  return (
    <NeedsYou
      groups={o.needs.map((n) => ({
        key: n.key,
        what: n.what,
        why: n.why ?? undefined,
        action: (
          <ButtonLink href={href(n.action.href)} variant={n.tone === "bad" ? "primary" : "plain"}>
            {n.action.label}
          </ButtonLink>
        ),
      }))}
    />
  )
}
