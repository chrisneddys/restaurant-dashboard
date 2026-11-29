"use client"

import { useState } from "react"
import { useRouter } from "next/navigation"
import {
  Answer,
  BarRows,
  BigNumber,
  BigNumbers,
  Button,
  ButtonLink,
  Card,
  Fold,
  Status,
  Statuses,
  Tabs,
  Tile,
  Tiles,
  type BarRow,
} from "@/components/counter/ui"
import { Kv, Note, Section } from "@/components/counter"
import { USAGE_TABS, type UsageTab } from "@/lib/counter/usage-tabs"
import type { SectionSources } from "@/lib/counter/adapters/types"
import type {
  UsageBar,
  UsageMeter,
  UsageSections,
  UsageService,
} from "@/lib/counter/adapters/monitoring-usage"

/**
 * Usage, shared by the desk and the phone (mock
 * https://claude.ai/artifact/Pm5K7tqfTHdXB5SoNkGCz6). Every figure and word
 * arrives from `adapters/monitoring-usage.ts`; this file only lays it out.
 *
 * Page layout (DESIGN.md): the question is "is anything close to a limit?".
 * The head answers it; five tabs as links with `?tab=`; lists stop at eight
 * with "Show all"; one Fold, for how the figures are worked out.
 */
const bars = (rows: UsageBar[]): BarRow[] =>
  rows.map((r) => ({ key: r.key, title: r.title, sub: r.sub, value: r.value, fill: Math.round(r.fill * 100) }))

const meterRows = (meters: UsageMeter[]): BarRow[] =>
  meters.map((m) => ({
    key: m.key,
    title: m.label,
    sub: m.value,
    value: m.pct,
    fill: Math.round(m.fill * 100),
    detail: m.note,
    tag: m.tone === "good" ? undefined : m.statusWord,
  }))

const NOT_STARTED = "Counting has not started yet. Figures appear after the first roll-up."

function ServiceCard({ s }: { s: UsageService }) {
  return (
    <Card label={s.name} caption={s.name}>
      <Note>{s.use}</Note>
      <Statuses>
        <Status tone={s.tone}>{s.statusWord}</Status>
      </Statuses>
      {s.meters.length > 0 ? <BarRows rows={meterRows(s.meters)} /> : <Note>{s.line}</Note>}
      {s.facts.length > 0 ? (
        <Kv rows={s.facts.map((f) => ({ label: f.k, value: f.v }))} />
      ) : null}
    </Card>
  )
}

export function UsageView({
  sections,
  tab,
  base,
  pending,
}: {
  sections: SectionSources<UsageSections>
  tab: UsageTab
  /** The page's own path, for the tab links. */
  base: string
  pending: boolean
}) {
  const router = useRouter()
  const [allServices, setAllServices] = useState(false)
  const [day, setDay] = useState<string | null>(null)

  return (
    <div className="cu-stack">
      <Section bare title="Is anything close to a limit?" data={sections.head} pending={pending}>
        {(h) => (
          <Card label="Is anything close to a limit?">
            <Answer>{h.sentence}</Answer>
            <Note>{h.fresh}</Note>
            <BigNumbers>
              <BigNumber label={h.big.label} value={h.big.value} sub={h.big.sub} missing={h.big.missing} />
            </BigNumbers>
            <Statuses>
              <Status tone={h.status.tone}>{h.status.word}</Status>
              {h.chips.map((c) => (
                <Status key={c.text} tone={c.tone} plain>
                  {c.text}
                </Status>
              ))}
            </Statuses>
          </Card>
        )}
      </Section>

      <Tabs
        label="Usage views"
        active={tab}
        items={USAGE_TABS.map((t) => ({ key: t.key, label: t.label, href: t.key === "summary" ? base : `${base}?tab=${t.key}` }))}
      />

      {tab === "summary" ? (
        <>
          <Section title="Closest to a limit" data={sections.summary} pending={pending}>
            {(s) => (s.limits.length > 0 ? <BarRows rows={meterRows(s.limits)} /> : <Note>{NOT_STARTED}</Note>)}
          </Section>
          <Section title="Where today's load goes" data={sections.summary} pending={pending}>
            {(s) =>
              s.started ? (
                <div className="cu-stack">
                  {s.resources.map((r) => (
                    <Card key={r.key} label={r.title} caption={`${r.title} · ${r.total}${r.estimated ? " · split by source is estimated" : ""}`}>
                      {r.rows.length > 0 ? <BarRows rows={bars(r.rows)} /> : <Note>Nothing counted yet today.</Note>}
                    </Card>
                  ))}
                </div>
              ) : (
                <Note>{NOT_STARTED}</Note>
              )
            }
          </Section>
          <Section title="Today, hour by hour" data={sections.summary} pending={pending}>
            {(s) => {
              const max = Math.max(1, ...s.hours.map((h) => h.value))
              return s.started ? (
                <>
                  <BarRows
                    rows={s.hours
                      .filter((h) => h.value > 0)
                      .slice(-8)
                      .map((h) => ({
                        key: h.key,
                        title: h.ariaLabel.split(":")[0],
                        value: h.top,
                        fill: Math.round((h.value / max) * 100),
                        tag: h.partial ? "so far" : undefined,
                      }))}
                  />
                  <Note>{s.hoursNote} The last eight hours with calls are shown.</Note>
                </>
              ) : (
                <Note>{NOT_STARTED}</Note>
              )
            }}
          </Section>
        </>
      ) : null}

      {tab === "sources" ? (
        <Section title="What each part of the app used today" data={sections.sources} pending={pending}>
          {(s) => (
            <div className="cu-stack">
              {s.cards.map((c) => (
                <Card key={c.key} label={c.name} caption={c.name}>
                  <Note>{c.how}</Note>
                  <BigNumbers>
                    <BigNumber label="Server calls today" value={c.calls} sub={c.vs} />
                  </BigNumbers>
                  <BarRows rows={bars(c.bars)} />
                </Card>
              ))}
              <Note>{s.note}</Note>
            </div>
          )}
        </Section>
      ) : null}

      {tab === "services" ? (
        <Section title="Every outside service" data={sections.services} pending={pending}>
          {(s) => {
            const shown = allServices ? s.rows : s.rows.slice(0, s.first)
            return (
              <div className="cu-stack">
                {shown.map((row) => (
                  <ServiceCard key={row.key} s={row} />
                ))}
                {s.rows.length > s.first ? (
                  <Button onClick={() => setAllServices((v) => !v)}>
                    {allServices ? "Show fewer" : `Show all ${s.rows.length}`}
                  </Button>
                ) : null}
                <Fold summary="How this is worked out">
                  <Note>{s.how}</Note>
                </Fold>
              </div>
            )
          }}
        </Section>
      ) : null}

      {tab === "live" ? (
        <Section title="Right now" data={sections.live} pending={pending}>
          {(l) => (
            <div className="cu-stack">
              <Tiles>
                {l.tiles.map((t) => (
                  <Tile key={t.key} label={t.label} value={t.value} sub={t.sub} tone={t.tone} />
                ))}
              </Tiles>
              <Button onClick={() => router.refresh()}>Refresh</Button>
              <Note>{l.note}</Note>
            </div>
          )}
        </Section>
      ) : null}

      {tab === "days" ? (
        <Section title="Day by day" data={sections.days} pending={pending}>
          {(d) => {
            if (!d.started) return <Note>{NOT_STARTED}</Note>
            const max = Math.max(1, ...d.days.map((x) => x.value))
            const recent = d.days.slice(-8).reverse()
            const picked = d.days.find((x) => x.key === day) ?? d.days.at(-1)!
            return (
              <div className="cu-stack">
                <Card label={d.title} caption={`${d.title} · server calls, newest first`}>
                  <BarRows
                    rows={recent.map((x) => ({
                      key: x.key,
                      title: x.ariaLabel.split(":")[0],
                      value: x.total,
                      fill: Math.round((x.value / max) * 100),
                      tag: x.partial ? "so far" : undefined,
                    }))}
                  />
                  <Statuses>
                    {recent.map((x) => (
                      <Button key={x.key} onClick={() => setDay(x.key)} aria-pressed={picked.key === x.key}>
                        {x.label}
                      </Button>
                    ))}
                  </Statuses>
                </Card>
                <Card label={picked.ariaLabel.split(":")[0]} caption={`${picked.ariaLabel.split(":")[0]} · ${picked.total}, by source`}>
                  <BarRows rows={bars(picked.rows).map((r) => ({ ...r, fill: r.fill }))} />
                </Card>
                <Note>{d.note}</Note>
              </div>
            )
          }}
        </Section>
      ) : null}
    </div>
  )
}

/**
 * The Usage page's answer and its "Closest to a limit" bars, for the
 * Monitoring page's Spending tab. The same sections and words as this page's
 * Summary tab, so the two cannot disagree; the rest of Usage is one link away.
 */
export function UsageLimits({
  sections,
  href,
  pending,
}: {
  sections: Pick<SectionSources<UsageSections>, "head" | "summary">
  href: string
  pending: boolean
}) {
  return (
    <>
      <Section bare title="Is anything close to a limit?" data={sections.head} pending={pending}>
        {(h) => (
          <Card label="Is anything close to a limit?" caption="Is anything close to a limit?">
            <Note>{h.sentence}</Note>
            <Statuses>
              <Status tone={h.status.tone}>{h.status.word}</Status>
            </Statuses>
          </Card>
        )}
      </Section>
      <Section title="Closest to a limit" data={sections.summary} pending={pending}>
        {(s) => (
          <div className="cu-stack">
            {s.limits.length > 0 ? <BarRows rows={meterRows(s.limits)} /> : <Note>{NOT_STARTED}</Note>}
            <ButtonLink href={href}>See every outside service</ButtonLink>
          </div>
        )}
      </Section>
    </>
  )
}
