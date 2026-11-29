"use client"

import { useState } from "react"
import Link from "next/link"
import { Section } from "@/components/counter"
import { Answer, Button, ButtonLink, Card, Fold, NeedsYou, Status, Statuses, Tabs } from "@/components/counter/ui"
import { CountUp } from "@/components/counter/motion/count-up"
import { money } from "@/lib/counter/format"
import { MONITORING_PLAIN_TABS, type MonitoringTab } from "@/lib/counter/monitoring-words"
import type { SectionSources } from "@/lib/counter/adapters/types"
import type { MonitoringPlainSections } from "@/lib/counter/adapters/monitoring-plain"
import type { UsageSections } from "@/lib/counter/adapters/monitoring-usage"
import { UsageLimits } from "./usage/usage-ui"
import {
  DataFlow,
  DayAxis,
  DayBars,
  Donut,
  ForecastBand,
  HealthRing,
  Heartbeat,
  HeartbeatKey,
  IconBox,
  MonIconMark,
} from "./monitoring-visuals"

/**
 * Monitoring, shared by the desk and the phone (mock
 * https://claude.ai/artifact/2ssAGD4xF8ron1V511nDuk). Every figure and word
 * arrives from `adapters/monitoring-plain.ts`; this file lays it out.
 *
 * Page layout (DESIGN.md): the question is "is everything running, and does
 * anything need me?". The head answers it on every tab; five tabs as links
 * with `?tab=`; the job list stops at eight with "Show all"; one Fold per tab
 * at most, each holding one thing.
 */

export interface DetailLink {
  label: string
  href: string
}

const ROWS_FIRST = 8


export function MonitoringView({
  sections,
  usage,
  tab,
  base,
  usageHref,
  details,
  pending,
}: {
  sections: Partial<SectionSources<MonitoringPlainSections>> & Pick<SectionSources<MonitoringPlainSections>, "head">
  /** The Usage page's answer, only on the Spending tab. */
  usage?: Pick<SectionSources<UsageSections>, "head" | "summary">
  tab: MonitoringTab
  /** The page's own path, for the tab links. */
  base: string
  usageHref: string
  /** The older, detailed monitoring pages, for whoever fixes the app. */
  details: DetailLink[]
  pending: boolean
}) {
  const [allJobs, setAllJobs] = useState(false)
  const href = (k: MonitoringTab) => (k === "summary" ? base : `${base}?tab=${k}`)

  return (
    <div className="cu-stack mo">
      <Section bare title="Is everything running?" data={sections.head} pending={pending}>
        {(h) => (
          <Card label="Is everything running?">
            <div className="mo-hero">
              <HealthRing working={h.working} total={h.total} tone={h.tone} />
              <div className="cu-stack">
                <Answer>{h.sentence}</Answer>
                <Statuses>
                  <Status tone={h.tone}>{h.statusWord}</Status>
                  {h.chips.map((c) => (
                    <Status key={c.text} tone={c.tone} plain>
                      {c.text}
                    </Status>
                  ))}
                </Statuses>
              </div>
            </div>
          </Card>
        )}
      </Section>

      <Tabs
        label="Monitoring views"
        active={tab}
        items={MONITORING_PLAIN_TABS.map((t) => ({ key: t.key, label: t.label, href: href(t.key) }))}
      />

      {tab === "summary" && sections.summary ? (
        <>
          <Section title="Where your data comes from" data={sections.summary} pending={pending}>
            {(s) => (
              <div className="cu-stack">
                <DataFlow feeds={s.feeds} />
                <div className="mo-key">
                  <span><i data-state="ok" />Flowing</span>
                  <span><i data-state="bad" />Stopped</span>
                </div>
              </div>
            )}
          </Section>
          <Section title="Is my data fresh?" data={sections.summary} pending={pending}>
            {(s) => (
              <div className="mo-tiles">
                {s.feeds.map((f, i) => (
                  <div key={f.key} className="mo-tile" style={{ animationDelay: `${i * 36}ms` }}>
                    <IconBox name={f.icon} tone={f.tone} />
                    <div>
                      <div className="mo-tile__t">{f.label}</div>
                      <div className="mo-tile__v">{f.line}</div>
                    </div>
                    <Status tone={f.tone}>{f.word}</Status>
                  </div>
                ))}
              </div>
            )}
          </Section>
          <Section bare title="Needs you" data={sections.summary} pending={pending}>
            {(s) =>
              s.needs.length > 0 ? (
                <NeedsYou
                  groups={s.needs.map((n) => ({
                    key: n.key,
                    what: n.what,
                    why: n.why,
                    action: <ButtonLink href={href("syncs")}>See Syncs</ButtonLink>,
                  }))}
                />
              ) : (
                <Card label="Needs you">
                  <div className="mo-line">
                    <MonIconMark name="bell" />
                    <span>Nothing needs you right now.</span>
                  </div>
                </Card>
              )
            }
          </Section>
          <Section bare title="Who used it and what the AI cost" data={sections.summary} pending={pending}>
            {(s) => (
              <div className="mo-pair">
                <Card label="Who used the dashboard" caption="Who used the dashboard">
                  <div className="mo-big">
                    <b className="mo-big__n">
                      <CountUp value={s.people.opens} format={(v) => Math.round(v).toLocaleString("en-US")} />
                    </b>
                    <span>
                      {s.people.opens === 1 ? "page" : "pages"} opened this week by {s.people.people}{" "}
                      {s.people.people === 1 ? "person" : "people"}
                    </span>
                  </div>
                  {s.people.top.length > 0 ? (
                    <p className="mo-note">
                      Most opened: {s.people.top.map((t) => `${t.name} (${t.n})`).join(", ")}.
                    </p>
                  ) : null}
                </Card>
                <Card label="What the AI cost" caption="What the AI cost">
                  <div className="mo-big">
                    <b className="mo-big__n">
                      <CountUp value={s.ai.last30} format={(v) => money(v, { cents: true })} />
                    </b>
                    <span>
                      last 30 days{s.ai.prev30 > 0 ? ` · was ${money(s.ai.prev30, { cents: true })}` : ""}
                    </span>
                  </div>
                  <ButtonLink href={href("spending")}>See Spending</ButtonLink>
                </Card>
              </div>
            )}
          </Section>
        </>
      ) : null}

      {tab === "syncs" && sections.syncs ? (
        <Section title="Every automatic job" meta={(s) => `${s.total} jobs`} data={sections.syncs} pending={pending}>
          {(s) => {
            let left = allJobs ? Infinity : ROWS_FIRST
            const groups = s.groups
              .map((g) => {
                const rows = g.rows.slice(0, Math.max(0, left))
                left -= rows.length
                return { ...g, rows }
              })
              .filter((g) => g.rows.length > 0)
            return (
              <div className="cu-stack">
                <Answer>{s.sentence}</Answer>
                <HeartbeatKey />
                {groups.map((g) => (
                  <div key={g.key} className="cu-stack">
                    <p className="mo-grp">{g.title}</p>
                    <ul className="mo-rows">
                      {g.rows.map((r) => (
                        <li key={r.key} className="mo-row">
                          <IconBox name={r.icon} tone={r.tone === "good" ? "off" : r.tone} />
                          <span className="mo-row__name">{r.name}</span>
                          <Status tone={r.tone}>{r.word}</Status>
                          <span className="mo-row__line">{r.line}</span>
                          <div className="mo-row__beat">
                            <Heartbeat cells={r.cells} days={s.days} />
                            <DayAxis days={s.days} />
                          </div>
                        </li>
                      ))}
                    </ul>
                  </div>
                ))}
                {s.total > ROWS_FIRST ? (
                  <Button onClick={() => setAllJobs((v) => !v)}>{allJobs ? "Show fewer" : `Show all ${s.total}`}</Button>
                ) : null}
                <Fold summary="What each job does">
                  <ul className="mo-does">
                    {s.groups.flatMap((g) => g.rows).map((r) => (
                      <li key={r.key}>
                        <b>{r.name}.</b> {r.does}
                      </li>
                    ))}
                  </ul>
                </Fold>
              </div>
            )
          }}
        </Section>
      ) : null}

      {tab === "problems" && sections.problems ? (
        <>
          <Section title="Problems per day" meta={(p) => `${p.total} in 7 days`} data={sections.problems} pending={pending}>
            {(p) => {
              const peak = Math.max(...p.days.map((d) => d.n))
              return (
                <div className="cu-stack">
                  <Answer>{p.sentence}</Answer>
                  <DayBars
                    values={p.days.map((d) => d.n)}
                    labels={p.days.map((d) => `${d.wd} ${d.d}`)}
                    fmt={(v) => String(v)}
                    strong={peak > 0 && peak * 2 > p.total ? [p.days.findIndex((d) => d.n === peak)] : []}
                    label={`Problems per day: ${p.days.map((d) => `${d.wd} ${d.d} ${d.n}`).join(", ")}`}
                  />
                </div>
              )
            }}
          </Section>
          <Section title="What went wrong" data={sections.problems} pending={pending}>
            {(p) =>
              p.rows.length === 0 ? (
                <p className="mo-note">Nothing went wrong in the last 7 days.</p>
              ) : (
                <ul className="mo-rows">
                  {p.rows.map((r) => (
                    <li key={r.key} className="mo-row">
                      <IconBox name={r.icon} tone={r.tone === "good" ? "off" : r.tone} />
                      <span className="mo-row__name">{r.title}</span>
                      <Status tone={r.tone}>{r.word}</Status>
                      <span className="mo-row__line">
                        {r.when} · {r.hint}
                      </span>
                    </li>
                  ))}
                </ul>
              )
            }
          </Section>
        </>
      ) : null}

      {tab === "spending" && sections.spending ? (
        <>
          <Section title="AI cost per week" data={sections.spending} pending={pending}>
            {(s) => (
              <div className="cu-stack">
                <Answer>{s.sentence}</Answer>
                <DayBars
                  values={s.weeks.map((w) => w.usd)}
                  labels={s.weeks.map((w) => (w.partial ? `${w.label}*` : w.label))}
                  fmt={(v) => money(v, { cents: true })}
                  faint={[s.weeks.length - 1]}
                  label={`AI cost per week: ${s.weeks.map((w) => `week of ${w.label} ${money(w.usd, { cents: true })}`).join(", ")}`}
                />
                <p className="mo-note">* This week so far. Weeks start on Monday.</p>
              </div>
            )}
          </Section>
          <Section title="Where it went" meta={() => "last 30 days"} data={sections.spending} pending={pending}>
            {(s) =>
              s.parts.length === 0 ? (
                <p className="mo-note">Nothing was spent on the AI in the last 30 days.</p>
              ) : (
                <div className="mo-split">
                  <Donut
                    parts={s.parts}
                    total={money(s.last30, { cents: true })}
                    label={`Where the AI cost went: ${s.parts.map((p) => `${p.label} ${money(p.usd, { cents: true })}`).join(", ")}`}
                  />
                  <ul className="mo-legend">
                    {s.parts.map((p, i) => (
                      <li key={p.key}>
                        <i data-i={i} />
                        <span>
                          {p.label}
                          {p.detail ? <span className="mo-note"> · {p.detail}</span> : null}
                        </span>
                        <b>{money(p.usd, { cents: true })}</b>
                      </li>
                    ))}
                  </ul>
                </div>
              )
            }
          </Section>
          {usage ? <UsageLimits sections={usage} href={usageHref} pending={pending} /> : null}
          <Section bare title="Database size" data={sections.spending} pending={pending}>
            {(s) => (
              <Card label="Database size">
                <div className="mo-line">
                  <MonIconMark name="chart" />
                  <span>{s.db ? `The database holds ${s.db}.` : "The database size has not been measured yet."}</span>
                </div>
              </Card>
            )}
          </Section>
        </>
      ) : null}

      {tab === "forecasts" && sections.forecasts ? (
        <>
          <Section title="How close the forecasts land" data={sections.forecasts} pending={pending}>
            {(f) => (
              <div className="cu-stack">
                <Answer>{f.sentence}</Answer>
                {f.accuracy ? (
                  <div className="mo-bigs">
                    <div className="mo-big">
                      <b className="mo-big__n">
                        <CountUp value={f.accuracy.missPct} format={(v) => `${Math.round(v)}%`} />
                      </b>
                      <span>off on an average day · {f.accuracy.store} sales, {f.accuracy.range}</span>
                    </div>
                    <div className="mo-big">
                      <b className="mo-big__n">
                        <CountUp value={f.accuracy.inside} format={(v) => String(Math.round(v))} />
                      </b>
                      <span>of {f.accuracy.of} days inside the forecast range</span>
                    </div>
                  </div>
                ) : (
                  <p className="mo-note">No forecast has been checked against sales yet.</p>
                )}
              </div>
            )}
          </Section>
          <Section title="Forecast against what you sold" meta={(f) => f.chart?.store} data={sections.forecasts} pending={pending}>
            {(f) =>
              f.chart ? (
                <div className="cu-stack">
                  <ForecastBand chart={f.chart} />
                  <div className="mo-key">
                    <span><i data-state="actual" />What you sold</span>
                    <span><i data-state="band" />Forecast range</span>
                    <span><i data-state="pred" />Forecast</span>
                  </div>
                  <p className="mo-note">A day with no dot has no sales total yet; a gap had no forecast.</p>
                </div>
              ) : (
                <p className="mo-note">Waiting on the first forecast checked against sales.</p>
              )
            }
          </Section>
          <Section title="Each forecast" data={sections.forecasts} pending={pending}>
            {(f) => (
              <ul className="mo-rows">
                {f.rows.map((r) => (
                  <li key={r.key} className="mo-row">
                    <IconBox name={r.icon} tone={r.tone === "good" ? "off" : r.tone} />
                    <span className="mo-row__name">
                      {r.name} <span className="mo-note">· {r.stores}</span>
                    </span>
                    <Status tone={r.tone}>{r.word}</Status>
                    <span className="mo-row__line">{r.line}</span>
                  </li>
                ))}
              </ul>
            )}
          </Section>
        </>
      ) : null}

      <Fold summary="Detail pages for whoever fixes the app">
        <ul className="mo-links">
          {details.map((d) => (
            <li key={d.href}>
              <Link href={d.href}>{d.label}</Link>
            </li>
          ))}
        </ul>
      </Fold>
    </div>
  )
}
