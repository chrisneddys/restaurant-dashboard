"use client"

import { useMemo } from "react"
import { usePathname, useRouter } from "next/navigation"
import { DateControl, Section, useCounterTransition, useOnPhone, useSurfaceHref } from "@/components/counter"
import { Answer, BigNumber, BigNumbers, WeekBars } from "@/components/counter/ui"
import type { SectionSources } from "@/lib/counter/adapters/types"
import type { NarrowedOrders, NarrowedOrdersSections } from "@/lib/counter/adapters/narrowed-orders"
import { CHANNELS, type ChannelId } from "@/lib/counter/channels"
import { rangeSubtitle } from "@/lib/counter/date-range"
import { hourSpan } from "@/lib/counter/day-orders"
import { count } from "@/lib/counter/format"
import { readCounterParams, writeCounterParams } from "@/lib/counter/url-state"
import { liveParams } from "@/lib/counter/live-params"
import { Capped, MoneyPage, OpenRow, OpenRows } from "@/app/dashboard/(counter)/money-ui"
import { Block, Chip, RecordHead } from "@/app/dashboard/(counter)/record-ui"

/**
 * Orders narrowed to an hour, an item, an app or the discounted ones, on both
 * surfaces. Every filter is in the address, so the narrowed list can be sent
 * to someone and Back undoes one tap at a time.
 */
export function NarrowedOrdersClient({
  params: paramsString,
  stores,
  today,
  sections,
}: {
  params: string
  stores: Array<{ id: string; name: string }>
  today: Date
  sections: SectionSources<NarrowedOrdersSections>
}) {
  const router = useRouter()
  const pathname = usePathname()
  const phone = useOnPhone()
  const { pending, startTransition } = useCounterTransition()
  const params = useMemo(() => new URLSearchParams(paramsString), [paramsString])
  const c = useMemo(() => readCounterParams(params, today), [params, today])
  const by = c.narrow ?? { hour: null, discounted: false, item: null }

  const push = (next: Parameters<typeof writeCounterParams>[1]) => {
    const qs = writeCounterParams(liveParams(params), next).toString()
    startTransition(() => router.push(qs ? `${pathname}?${qs}` : pathname, { scroll: false }))
  }
  const narrow = (next: Partial<typeof by>) => push({ narrow: { ...by, ...next } })
  const store = stores.find((s) => s.id === c.storeId)?.name ?? "All stores"

  return (
    <MoneyPage>
      <RecordHead title="Orders" sub={rangeSubtitle(store, c.range, "none")}>
        <DateControl
          presetId={c.presetId}
          comparisonId={c.comparisonId}
          range={c.range}
          onPreset={(id) => push({ presetId: id })}
          onComparison={(id) => push({ comparisonId: id })}
          onRange={(range) => push({ range })}
        />
      </RecordHead>
      <Section bare title="Narrowed orders" data={sections.narrowed} pending={pending}>
        {(n) => (
          <div className="lk-page">
            <div className="lk-chips" role="group" aria-label="Narrow the orders">
              {by.hour !== null ? (
                <Chip on onClick={() => narrow({ hour: null })}>
                  {hourSpan(by.hour)} <span aria-hidden>×</span>
                </Chip>
              ) : null}
              <Chip on={by.discounted} onClick={() => narrow({ discounted: !by.discounted })}>
                Discounted {by.discounted ? <span aria-hidden>×</span> : null}
              </Chip>
              <Pick label="Item" any="Any item" value={by.item} options={withPicked(n.items, by.item)} onPick={(item) => narrow({ item })} />
              <Pick
                label="App"
                any="Any app"
                value={c.channels[0] ?? null}
                options={CHANNELS.map((ch) => ({ value: ch.id, label: ch.name }))}
                onPick={(id) => push({ channels: id ? [id as ChannelId] : [] })}
              />
              <Chip on={false} onClick={() => push({ narrow: null, channels: [], search: "" })}>
                Show every order
              </Chip>
            </div>
            <Answer>{n.sentence}</Answer>
            <Figures n={n} />
            <WeekBars
              title={by.discounted ? "Discounted orders by hour" : "Orders by hour"}
              onPick={(key) => narrow({ hour: by.hour === Number(key) ? null : Number(key) })}
              weeks={n.hours.map((h) => ({
                key: String(h.hour),
                label: phone && n.hours.length > 8 ? h.label.replace(/[ap]m$/, "") : h.label,
                value: h.orders,
                top: h.orders > 0 ? String(h.orders) : "",
                selected: h.hour === by.hour,
                ariaLabel: `${hourSpan(h.hour)}, ${h.orders} orders`,
              }))}
            />
            {n.rows.length > 0 ? <OrderRows n={n} /> : null}
          </div>
        )}
      </Section>
    </MoneyPage>
  )
}

/** The item in the address may be one nobody ordered that day: it still has to show as picked. */
const withPicked = (items: string[], picked: string | null) =>
  (picked !== null && !items.includes(picked) ? [picked, ...items] : items).map((i) => ({ value: i, label: i }))

function Pick({ label, any, value, options, onPick }: { label: string; any: string; value: string | null; options: Array<{ value: string; label: string }>; onPick: (v: string | null) => void }) {
  return (
    <select className="tog lk-pick" data-on={value !== null || undefined} aria-label={label} value={value ?? ""} onChange={(e) => onPick(e.target.value || null)}>
      <option value="">{any}</option>
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  )
}

function Figures({ n }: { n: NarrowedOrders }) {
  return (
    <BigNumbers>
      <BigNumber label="Orders shown" value={count(n.shown)} sub={`of ${count(n.ofAll)} that day`} />
      <BigNumber label="Discounts" value={n.discounts} />
      <BigNumber label="Sales after discounts" value={n.sales} />
    </BigNumbers>
  )
}

function OrderRows({ n }: { n: NarrowedOrders }) {
  const href = useSurfaceHref()
  return (
    <Block title="These orders" note="earliest first">
      <Capped rows={n.rows} cap={8} noun="orders">
        {(shown) => (
          <OpenRows label="Orders">
            {shown.map((o) => (
              <OpenRow
                key={o.key}
                title={o.title}
                sub={o.sub}
                href={href(o.href)}
                end={
                  <span className="lk-step">
                    <b>{o.ticket}</b>
                    {o.off ? <small>{o.off}</small> : null}
                  </span>
                }
              />
            ))}
          </OpenRows>
        )}
      </Capped>
    </Block>
  )
}
