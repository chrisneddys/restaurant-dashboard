"use client"

import { useState, type CSSProperties } from "react"
import { useRouter } from "next/navigation"
import { Section, useCounterTransition, usePageChrome, useSurfaceHref } from "@/components/counter"
import { IntentLink } from "@/components/counter/shell/intent-link"
import { checkTaskHref } from "@/lib/counter/links"
import type { SectionSources } from "@/lib/counter/adapters/types"
import type { ReportData, ReportSections } from "@/lib/counter/adapters/checks"
import { ChecksHead } from "../checks-ui"
import { PageTabs, Tile, Tiles } from "@/components/counter/ui"
import { PlainHead } from "../checks-plain-ui"

/**
 * Store checks — Report. What the saved ticks say over 7, 14 or 30 days: the
 * share of tasks done, the tasks missed most, the nights that slip, and what
 * each person did. Every figure is counted from the ticks; nothing is guessed.
 * The same client renders on the desk and the phone; the layout stacks. The
 * answer and its figures stay; what gets missed, the weekdays and the crew are
 * three tabs.
 */
export function ChecksReportClient({ sections }: { sections: SectionSources<ReportSections> }) {
  usePageChrome({ leaf: "Report", askSuggestions: ["Which task gets missed most?"] })
  const { pending } = useCounterTransition()
  return (
    <>
      <ChecksHead sub="What the checks say" />
      <Section bare title="Report" data={sections.report} pending={pending}>
        {(d) => <Report data={d} />}
      </Section>
    </>
  )
}

const RANGES = [7, 14, 30] as const

function Report({ data }: { data: ReportData }) {
  const router = useRouter()
  const href = useSurfaceHref()
  const f = data.figures
  const setRange = (r: number) => {
    const q = new URLSearchParams()
    q.set("range", String(r))
    if (data.storeId) q.set("store", data.storeId)
    router.push(href(`/dashboard/checks/report?${q.toString()}`))
  }
  const delta = f.share && data.prevPct !== null ? f.share.pct - data.prevPct : null
  const quiet = f.checks.due === 0 && f.people.length === 0
  const tiles: { n: number; label: string; tone?: "good" | "warn" | "bad" }[] = [
    { n: f.checks.complete, label: "all done", tone: "good" },
    { n: f.checks.partial, label: "some missed", tone: "warn" },
    { n: f.checks.missed, label: "not started", tone: "bad" },
    { n: f.checks.late, label: "done late", tone: "warn" },
    { n: f.rushed, label: "ticked in a rush", tone: "warn" },
    { n: f.photosSentBack, label: "photos sent back" },
  ]

  return (
    <div className="ck-rep">
      <div className="ck-spread">
        <div className="seg" role="group" aria-label="Range">
          {RANGES.map((r) => (
            <button key={r} type="button" aria-pressed={data.range === r} onClick={() => setRange(r)}>
              {r} days
            </button>
          ))}
        </div>
      </div>

      <PlainHead
        sentence={data.sentence}
        figure={f.share ? `${f.share.pct}%` : null}
        figureLabel={f.share ? `of tasks done · ${f.share.done} of ${f.share.total}` : "no task lists due"}
        delta={delta}
        deltaLabel={`vs the ${data.range} days before`}
      />

      {/* Quiet days (design review 2026-11-11): five "0" tiles and three empty
          cards said what the sentence above already says. Nothing due means
          the sentence alone; otherwise a tile shows only when it counts
          something, beside "checks due". */}
      {quiet ? null : (
        <div className="ck-rep__tiles">
        <Tiles>
          <Tile value={f.checks.due} label="checks due" />
          {tiles
            .filter((t) => t.n > 0)
            .map((t) => (
              <Tile key={t.label} value={t.n} label={t.label} tone={t.tone} />
            ))}
        </Tiles>
        </div>
      )}

      {quiet ? null : (
        <PageTabs
          label="Report"
          tabs={[
            {
              key: "missed",
              label: "Missed most",
              content: (
                <div className={data.topFlags.length > 0 ? "ck-rep__grid" : undefined}>
                  <section className="ck-rep__c">
                    <h3>Missed most</h3>
                    {f.mostMissed.length === 0 ? (
                      <p className="ck-meta">No task was missed in these {data.range} days.</p>
                    ) : (
                      <BarList
                        rows={f.mostMissed.map((t) => ({
                          key: `${t.store}:${t.check}:${t.item}`,
                          item: t.item,
                          where: data.storeId ? t.check : `${t.store} · ${t.check}`,
                          count: `${t.missed} of ${t.of}`,
                          share: t.missed / t.of,
                          href: checkTaskHref(t),
                        }))}
                      />
                    )}
                  </section>
                  {data.topFlags.length > 0 && (
                    <section className="ck-rep__c">
                      <h3>Flagged most</h3>
                      <BarList
                        warn
                        rows={data.topFlags.map((t) => ({
                          key: `${t.store}:${t.item}`,
                          item: t.item,
                          where: data.storeId ? null : t.store,
                          count: `${t.count}×`,
                          share: t.count / data.topFlags[0].count,
                        }))}
                      />
                      <p className="ck-meta">Tasks crew marked as needing attention.</p>
                    </section>
                  )}
                </div>
              ),
            },
            {
              key: "weekdays",
              label: "Weekdays",
              content: (
                <section className="ck-rep__c">
                  <h3>By weekday</h3>
                  {f.weekdays.length === 0 ? (
                    <p className="ck-meta">No check with a task list was due.</p>
                  ) : (
                    <div className="ck-rep__wks">
                      {f.weekdays.map((w) => (
                        <div key={w.kind} className="ck-rep__wk">
                          <b>{w.label}</b>
                          <div className="ck-rep__wkrow">
                            {w.days.map((d, i) => (
                              <div
                                key={d.weekday}
                                className={`ck-rep__wd${d.pct === null ? " none" : d.pct === 100 ? " full" : d.pct >= 80 ? " most" : " low"}`}
                                title={d.pct === null ? `${d.short}: none due` : `${d.short}: ${d.pct}% of tasks over ${d.checks} checks`}
                              >
                                <b>{d.pct === null ? "—" : `${d.pct}%`}</b>
                                <span className="ck-rep__col" aria-hidden>
                                  <i style={{ height: `${d.pct ?? 0}%`, "--i": i } as CSSProperties} />
                                </span>
                                <span>{d.short}</span>
                              </div>
                            ))}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                  <p className="ck-meta">Share of tasks done, by the day the check belongs to.</p>
                </section>
              ),
            },
            {
              key: "crew",
              label: "Crew",
              content: (
                <section className="ck-rep__c ck-rep__people">
                  <h3>Crew</h3>
                  <Crew people={f.people} range={data.range} />
                </section>
              ),
            },
          ]}
        />
      )}
    </div>
  )
}

const TOP = 5

type Bar = { key: string; item: string; where: string | null; count: string; share: number; href?: string }

/** The worst few as bars that grow in; the rest one press away. */
function BarList({ rows, warn }: { rows: Bar[]; warn?: boolean }) {
  const href = useSurfaceHref()
  const [all, setAll] = useState(false)
  const shown = all ? rows : rows.slice(0, TOP)
  return (
    <>
      <ol className={`ck-rep__bars${warn ? " ck-rep__bars--warn" : ""}`}>
        {shown.map((t, i) => (
          <li key={t.key}>
            <div className="ck-rep__barhead">
              <span>
                <b>
                  {t.href ? (
                    <IntentLink className="lk-name" href={href(t.href)}>
                      {t.item}
                    </IntentLink>
                  ) : (
                    t.item
                  )}
                </b>
                {t.where ? <span className="ck-meta">{t.where}</span> : null}
              </span>
              <b>{t.count}</b>
            </div>
            <div className="ck-rep__bar" aria-hidden>
              <span style={{ width: `${Math.round(t.share * 100)}%`, "--i": i } as CSSProperties} />
            </div>
          </li>
        ))}
      </ol>
      {rows.length > shown.length && (
        <button type="button" className="btn ck-rep__all" onClick={() => setAll(true)}>
          Show all {rows.length}
        </button>
      )}
    </>
  )
}

function Crew({ people, range }: { people: ReportData["figures"]["people"]; range: number }) {
  const [all, setAll] = useState(false)
  if (people.length === 0) return <p className="ck-meta">Nobody ticked a task in these {range} days.</p>
  const shown = all ? people : people.slice(0, 8)
  return (
    <>
      <div className="ck-rep__prow ck-rep__phead ck-meta" aria-hidden>
        <span>Name</span>
        <span>Checks</span>
        <span>Tasks</span>
        <span>Late</span>
        <span>Notes</span>
        <span>Typical time</span>
      </div>
      <ul>
        {shown.map((p) => (
          <li key={p.name} className="ck-rep__prow">
            <b>{p.name}</b>
            <span data-l="Checks">{p.checks}</span>
            <span data-l="Tasks">{p.tasks}</span>
            <span data-l="Late">{p.lateTicks}</span>
            <span data-l="Notes">{p.notes}</span>
            <span data-l="Typical time">{p.typicalSpan ?? "—"}</span>
          </li>
        ))}
      </ul>
      {people.length > shown.length && (
        <button type="button" className="btn ck-rep__all" onClick={() => setAll(true)}>
          Show all {people.length}
        </button>
      )}
      <p className="ck-meta">Typical time is the middle of each person&apos;s first-to-last tick on a check.</p>
    </>
  )
}
