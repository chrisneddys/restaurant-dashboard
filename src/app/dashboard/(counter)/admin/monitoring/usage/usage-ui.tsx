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
import { useReducedMotion } from "@/components/counter/motion/use-reduced-motion"
import { USAGE_TABS, type UsageTab } from "@/lib/counter/usage-tabs"
import type { SectionSources } from "@/lib/counter/adapters/types"
import type {
  UsageBar,
  UsageMeter,
  UsageSections,
  UsageService,
} from "@/lib/counter/adapters/monitoring-usage"
import { FlowDrawing, HourBars, MonthGrid, SourceChips, SourceKey, SourceRows, StackedShares } from "./usage-charts"
import { CpuCheck, KeyDates } from "./usage-forms"

/**
 * Usage, shared by the desk and the phone (mock
 * https://claude.ai/artifact/Pm5K7tqfTHdXB5SoNkGCz6). Every figure and word
 * arrives from `adapters/monitoring-usage.ts`; this file only lays it out.
 *
 * Page layout (DESIGN.md): the question is "is anything close to a limit?".
 * The head answers it; five tabs as links with `?tab=`; lists stop at eight
 * with "Show all"; one Fold, for how the figures are worked out.
 *
 * The flow drawing and the stacked bars are the same split. Which one shows
 * is decided by the block's own width (a container query in
 * `counter-usage.css`): the drawing on a desk, stacked bars on a phone, as the
 * spec asks.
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
  canEdit = false,
}: {
  sections: SectionSources<UsageSections>
  tab: UsageTab
  /** The page's own path, for the tab links. */
  base: string
  pending: boolean
  /** A developer may type key end dates and Vercel's own figure. The actions check again. */
  canEdit?: boolean
}) {
  const router = useRouter()
  const reduced = useReducedMotion()
  const [allServices, setAllServices] = useState(false)
  const [day, setDay] = useState<string | null>(null)
  const [source, setSource] = useState<string | null>(null)
  const [paused, setPaused] = useState(false)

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
          <Section title="Where today's load goes" data={sections.summary} pending={pending}>
            {(s) =>
              s.started ? (
                <div className="us-load">
                  <div className="us-load__top">
                    <SourceChips sources={s.sources} picked={source} onPick={setSource} />
                    {/* Anything that loops has a way to stop it. Left out when the
                        device already asks for less motion: nothing moves to pause. */}
                    {reduced ? null : (
                      <button type="button" className="us-link" onClick={() => setPaused((v) => !v)}>
                        {paused ? "Resume live view" : "Pause live view"}
                      </button>
                    )}
                  </div>
                  <div className="us-flow">
                    <FlowDrawing summary={s} picked={source} moving={!reduced && !paused} />
                  </div>
                  <StackedShares summary={s} picked={source} />
                  <Note live measure>
                    {source ? s.picked[source] : s.flowNote}
                  </Note>
                </div>
              ) : (
                <Note>{NOT_STARTED}</Note>
              )
            }
          </Section>
          <div className="us-pair">
            <Section title="Closest to a limit" data={sections.summary} pending={pending}>
              {(s) => (s.limits.length > 0 ? <BarRows rows={meterRows(s.limits)} /> : <Note>{NOT_STARTED}</Note>)}
            </Section>
            <Section title="Today, hour by hour" data={sections.summary} pending={pending}>
              {(s) =>
                s.started ? (
                  <div className="cu-stack">
                    <HourBars hours={s.hours} />
                    <SourceKey sources={s.sources} />
                    <Note>{s.hoursNote}</Note>
                  </div>
                ) : (
                  <Note>{NOT_STARTED}</Note>
                )
              }
            </Section>
          </div>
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
                <Card label="Vercel CPU, the app against Vercel" caption="Vercel CPU: the app's measure against Vercel's own">
                  <CpuCheck check={s.cpuCheck} canEdit={canEdit} />
                </Card>
                <Card label="Key end dates" caption="Key end dates">
                  <KeyDates services={s} canEdit={canEdit} />
                </Card>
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
            const picked = d.days.find((x) => x.key === (day ?? d.initial)) ?? null
            return (
              <div className="us-pair">
                <Card label={d.title} caption={d.title}>
                  <MonthGrid days={d} picked={picked?.key ?? null} onPick={setDay} />
                </Card>
                {picked ? (
                  <Card label={picked.title} caption={`${picked.title}${picked.partial ? ", so far" : ""} · ${picked.total}`}>
                    {picked.rows.length > 0 ? (
                      <SourceRows rows={picked.rows} />
                    ) : (
                      <Note>Nothing was counted this day.</Note>
                    )}
                    <Note>{d.note}</Note>
                  </Card>
                ) : null}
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
