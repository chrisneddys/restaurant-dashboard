"use client"

import { useRouter } from "next/navigation"
import { Section, useCounterTransition, useOnPhone, useSurfaceHref } from "@/components/counter"
import { Answer, BigNumber, BigNumbers, ButtonLink, ButtonRow, WeekBars } from "@/components/counter/ui"
import { addDays, dayLabel } from "@/lib/checks/time"
import type { StoreDayMoney, StoreDayRow, StoreDaySections } from "@/lib/counter/adapters/store-day"
import type { SectionSources } from "@/lib/counter/adapters/types"
import { KEPT, SALES } from "@/lib/counter/words"
import { hourSpan } from "@/lib/counter/day-orders"
import { storeDayHref } from "@/lib/counter/links"
import type { NeedRow } from "@/lib/counter/store-day-plain"
import { Capped, MoneyPage, OpenRow, OpenRows } from "@/app/dashboard/(counter)/money-ui"
import { Block, RecordHead } from "@/app/dashboard/(counter)/record-ui"

/** One store on one day. Every line opens the page about that line. */
export function StoreDayClient({ store, storeId, day, today, sections }: { store: string; storeId: string; day: string; today: string; sections: SectionSources<StoreDaySections> }) {
  const router = useRouter()
  const href = useSurfaceHref()
  const phone = useOnPhone()
  const { pending, startTransition } = useCounterTransition()
  const go = (to: string) => startTransition(() => router.push(href(to), { scroll: false }))
  const step = <DayStep storeId={storeId} day={day} today={today} />
  return (
    <MoneyPage>
      <RecordHead title={store} sub={dayLabel(day)}>
        {step}
      </RecordHead>
      {phone ? step : null}
      <Section bare title="The day in a sentence" data={sections.money} pending={pending}>
        {(m) => <Money m={m} />}
      </Section>
      <div className="lk-two">
        <Block title="Still needs you">
          <Section bare title="Still needs you" data={sections.needs} pending={pending}>
            {(rows) => <Needs rows={rows} />}
          </Section>
        </Block>
        <Section bare title="Orders by hour" data={sections.hours} pending={pending}>
          {(hours) =>
            hours.length === 0 ? (
              <p className="lk-note">No orders came in that day.</p>
            ) : (
              <WeekBars
                title="Orders by hour, tap one to open it"
                onPick={(key) => {
                  const h = hours.find((x) => String(x.hour) === key)
                  if (h) go(h.href)
                }}
                weeks={hours.map((h) => ({
                  key: String(h.hour),
                  label: hours.length > 8 ? h.label.replace(/[ap]m$/, "") : h.label,
                  value: h.orders,
                  top: h.orders > 0 ? String(h.orders) : "",
                  ariaLabel: `${hourSpan(h.hour)}, ${h.orders} orders`,
                }))}
              />
            )
          }
        </Section>
      </div>
      <Block title="The rest of the day">
        <Section bare title="The rest of the day" data={sections.rest} pending={pending}>
          {(rows) => <Rest rows={rows} />}
        </Section>
      </Block>
    </MoneyPage>
  )
}

function DayStep({ storeId, day, today }: { storeId: string; day: string; today: string }) {
  const router = useRouter()
  const href = useSurfaceHref()
  const { startTransition } = useCounterTransition()
  const to = (d: string) => href(storeDayHref(storeId, d))
  return (
    <div className="lk-step-day">
      <ButtonLink href={to(addDays(day, -1))}>
        <span aria-hidden>‹</span>
        <span className="sr-only">The day before</span>
      </ButtonLink>
      <input
        className="lk-input"
        type="date"
        aria-label="Day"
        max={today}
        value={day}
        onChange={(e) => {
          const next = e.target.value
          if (next && next <= today) startTransition(() => router.push(to(next), { scroll: false }))
        }}
      />
      {day < today ? (
        <ButtonLink href={to(addDays(day, 1))}>
          <span aria-hidden>›</span>
          <span className="sr-only">The day after</span>
        </ButtonLink>
      ) : null}
    </div>
  )
}

function Money({ m }: { m: StoreDayMoney }) {
  const href = useSurfaceHref()
  return (
    <div className="lk-page">
      <Answer>{m.sentence}</Answer>
      <BigNumbers>
        <BigNumber label={SALES} value={m.sales} vs={m.vs ?? undefined} missing={m.open ?? undefined} />
        {m.kept ? <BigNumber label={KEPT} value={m.kept.value} sub={m.kept.sub} atMost={m.kept.atMost} missing={m.kept.missing} /> : null}
        <BigNumber label="Labor, of sales" value={m.labor.value} sub={m.labor.sub} missing={m.labor.missing} />
      </BigNumbers>
      <ButtonRow>
        <ButtonLink href={href(m.pnlHref)}>Where the money went</ButtonLink>
      </ButtonRow>
    </div>
  )
}

function Needs({ rows }: { rows: NeedRow[] }) {
  const href = useSurfaceHref()
  if (rows.length === 0) return <p className="lk-note">Nothing from this day is waiting on you.</p>
  return (
    <Capped rows={rows} cap={6} noun="things">
      {(shown) => (
        <OpenRows label="Still needs you">
          {shown.map((r) => (
            <OpenRow key={r.key} lead={r.lead} title={r.title} sub={r.sub} href={href(r.href)} />
          ))}
        </OpenRows>
      )}
    </Capped>
  )
}

function Rest({ rows }: { rows: StoreDayRow[] }) {
  const href = useSurfaceHref()
  return (
    <OpenRows label="The rest of the day">
      {rows.map((r) => (
        <OpenRow key={r.key} lead={r.lead} title={r.title} sub={r.sub} end={r.end} href={href(r.href)} />
      ))}
    </OpenRows>
  )
}
