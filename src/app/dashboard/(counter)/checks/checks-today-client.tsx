"use client"

import { CheckDetail, PlainHead } from "./checks-plain-ui"
import { useEffect, useState } from "react"
import { useRouter } from "next/navigation"
import { IntentLink as Link } from "@/components/counter/shell/intent-link"
import { Section, useCounterTransition, usePageChrome, useSurfaceHref } from "@/components/counter"
import { setChecksPaused, setStoreClosed } from "@/lib/counter/actions/checks"
import { shortStoreName } from "@/lib/checks/names"
import type { SectionSources } from "@/lib/counter/adapters/types"
import type { TodayData, TodaySections, CellView } from "@/lib/counter/adapters/checks"
import { ChecksHead, Glyph, Legend, OutcomeLine, type Outcome } from "./checks-ui"
import { useUrlParam } from "@/components/counter/keep/use-url-param"
import { ClosedDayOffers, ClosedDaysAhead } from "./closed-days-ui"
import { actMarks, useAct } from "@/components/counter/ui"

/**
 * Store checks — Today. One card per store with its Morning and Night check
 * live (tasks done, who is on it, when it closes), a week strip under each,
 * and the full timestamped log of whichever check is picked. Missed checks
 * from yesterday and today fold into one summary at the top instead of a
 * card each.
 */
export function ChecksTodayClient({ sections }: { sections: SectionSources<TodaySections> }) {
  usePageChrome({
    leaf: "Store checks",
    askSuggestions: ["Which store misses the most checks?", "Who did last night's check?"],
  })
  const { pending } = useCounterTransition()
  useRefreshOnCheckChanges()

  return (
    <>
      <ChecksHead sub="Morning and Night · LA time" />
      <Section bare title="Store checks, made plain" data={sections.today} pending={pending}>
        {(d) => (
          <PlainHead
            sentence={d.plain.sentence}
            figure={d.plain.share ? `${d.plain.share.pct}%` : null}
            figureLabel={d.plain.share ? `${d.plain.shareLabel} · ${d.plain.share.done} of ${d.plain.share.total}` : "Nothing was due yesterday"}
            delta={d.plain.delta}
            deltaLabel={d.plain.deltaLabel}
          />
        )}
      </Section>
      <Section bare title="Missed checks" data={sections.today} pending={pending}>
        {(d) => <Missed data={d} />}
      </Section>
      <Section bare title="Days the store looks closed" data={sections.today} pending={pending}>
        {(d) => <ClosedDayOffers days={d.closedDays} />}
      </Section>
      <Section title="Today" meta={(d) => d.dayLabel} data={sections.today} pending={pending} pad={false}>
        {(d) => <Stores data={d} />}
      </Section>
    </>
  )
}

/** How often the page asks whether any check changed, while it is on screen. */
const CHANGES_POLL_MS = 30_000

/**
 * Crew ticks and submits show without a reload: while the page is on screen
 * it asks /api/checks/changes (one Redis read, no database) every 30 s, and
 * reloads its figures only when the answer moved. Nothing while the tab is
 * hidden; one ask straight away when it comes back.
 */
function useRefreshOnCheckChanges() {
  const router = useRouter()
  useEffect(() => {
    let seen: number | null | undefined
    let id: number | undefined
    const ask = async () => {
      try {
        const res = await fetch("/api/checks/changes", { cache: "no-store" })
        if (!res.ok) return
        const { gen } = (await res.json()) as { gen: number | null }
        if (gen === null) return
        if (seen !== undefined && seen !== null && gen !== seen) router.refresh()
        seen = gen
      } catch {}
    }
    const stop = () => {
      if (id !== undefined) window.clearInterval(id)
      id = undefined
    }
    const start = () => {
      stop()
      id = window.setInterval(() => void ask(), CHANGES_POLL_MS)
    }
    const onVisibility = () => {
      if (document.hidden) return stop()
      void ask()
      start()
    }
    if (!document.hidden) {
      void ask()
      start()
    }
    document.addEventListener("visibilitychange", onVisibility)
    return () => {
      stop()
      document.removeEventListener("visibilitychange", onVisibility)
    }
  }, [router])
}

export function Missed({ data }: { data: TodayData }) {
  const href = useSurfaceHref()
  const m = data.missed
  if (!m) return null
  return (
    <div className="ck-sum" role="status">
      <div className="ck-spread">
        <h3>
          {m.count} check{m.count === 1 ? "" : "s"} missed since yesterday
        </h3>
        <Link className="btn" href={href("/dashboard/checks/history")}>
          Open History
        </Link>
      </div>
      <span className="ck-meta">{m.line}</span>
      <div className="ck-sumgrid" style={{ gridTemplateColumns: `minmax(90px,auto) repeat(${m.stores[0]?.cells.length ?? 0}, minmax(0,1fr))` }}>
        <span />
        {(m.stores[0]?.cells ?? []).map((c) => (
          <span key={`${c.day}-${c.kind}`} className="ck-mono" style={{ textAlign: "center" }}>
            {c.label}
          </span>
        ))}
        {m.stores.map((s) => (
          <SumRow key={s.id} name={shortStoreName(s.name)} cells={s.cells} />
        ))}
      </div>
    </div>
  )
}

function SumRow({ name, cells }: { name: string; cells: NonNullable<TodayData["missed"]>["stores"][number]["cells"] }) {
  return (
    <>
      <span>{name}</span>
      {cells.map((c) => (
        <span key={`${c.day}-${c.kind}`} style={{ display: "grid", justifyItems: "center" }}>
          <Glyph status={c.status} small title={`${name} · ${c.label}`} />
        </span>
      ))}
    </>
  )
}

type Pick = { storeId: string; day: string; kind: string }

/** A check pick in the URL: `?check=<storeId>~<day>~<kind>`. */
function encodePick(p: Pick | null): string {
  return p ? `${p.storeId}~${p.day}~${p.kind}` : ""
}
function decodePick(raw: string): Pick | null {
  const [storeId, day, kind] = raw.split("~")
  return storeId && day && kind ? { storeId, day, kind } : null
}

function Stores({ data }: { data: TodayData }) {
  // The open check lives in the URL so leaving and coming back keeps it.
  const [rawPick, setRawPick] = useUrlParam("check", "")
  const fallbackPick = (): Pick | null => {
    const s = data.stores.find((x) => !x.preOpen)
    const c = s?.cells.find((x) => x?.live) ?? s?.cells.find(Boolean)
    return s && c ? { storeId: s.id, day: c.day, kind: c.kind } : null
  }
  // A remembered pick that no longer matches a cell (yesterday's day, an old
  // link) falls back to the default rather than an empty panel.
  const fromUrl = decodePick(rawPick)
  const pick: Pick | null =
    fromUrl &&
    data.stores.some((s) => s.id === fromUrl.storeId && s.cells.some((c) => c?.day === fromUrl.day && c?.kind === fromUrl.kind))
      ? fromUrl
      : fallbackPick()
  const setPick = (p: Pick | null) => setRawPick(encodePick(p))
  const picked = (() => {
    if (!pick) return null
    const s = data.stores.find((x) => x.id === pick.storeId)
    const c = s?.week.find((w) => w.day === pick.day)?.cells.find((x) => x?.kind === pick.kind)
    const label = data.columns.find((x) => x.kind === pick.kind)?.label ?? ""
    return s && c ? { storeId: s.id, store: shortStoreName(s.name), label, cell: c } : null
  })()
  const isPicked = (storeId: string, c: CellView) =>
    pick?.storeId === storeId && pick.day === c.day && pick.kind === c.kind

  return (
    <>
      <div className="ck-split" style={{ padding: 0 }}>
        <div className="ck-stores">
          {data.stores.map((s) => (
            <div key={s.id} className={`ck-store${s.preOpen ? " ck-store--off" : ""}`}>
              {/* Name over its rate, always: side by side, a long store name
                  pushed the rate under it on one card and not the next, so
                  the tiles below sat at two heights. */}
              <div className="ck-storehead">
                <h3>{shortStoreName(s.name)}</h3>
                <span className="ck-meta">
                  {s.preOpen
                    ? "Not open yet"
                    : s.rate7 === null
                      ? "7-day on time · nothing due yet"
                      : `7-day on time · ${s.rate7}%`}
                </span>
              </div>
              {s.preOpen ? (
                <span className="ck-meta">
                  Checks are paused, so nothing counts as missed. They start on their own when the store is set to Open
                  in store settings.
                </span>
              ) : (
                <>
                  {s.paused && <PausedNote storeId={s.id} since={s.paused} />}
                  <div className="ck-pair">
                    {s.cells.map((c, i) =>
                      c ? (
                        <Tile
                          key={c.kind}
                          label={tileLabel(data, s, c, data.columns[i].label)}
                          cell={c}
                          pressed={isPicked(s.id, c)}
                          onClick={() => setPick({ storeId: s.id, day: c.day, kind: c.kind })}
                        />
                      ) : (
                        <span key={data.columns[i].kind} className="ck-meta">
                          Not set up
                        </span>
                      ),
                    )}
                  </div>
                  <div className="ck-week" aria-label="This week, Morning then Night">
                    {s.week.map((w) => (
                      <div key={w.day}>
                        <span className="ck-mono">{w.top}</span>
                        <span className="pair">
                          {w.cells.map((c, i) =>
                            c ? (
                              <Glyph
                                key={c.kind}
                                status={c.status}
                                small
                                flagged={c.flags.length > 0}
                                pressed={isPicked(s.id, c)}
                                title={`${w.top} · ${data.columns[i].label} · ${c.label}`}
                                onClick={() => setPick({ storeId: s.id, day: c.day, kind: c.kind })}
                              />
                            ) : null,
                          )}
                        </span>
                      </div>
                    ))}
                  </div>
                  <span className="ck-row">
                    <ClosedToggle storeId={s.id} day={data.day} closed={s.closedToday} />
                    {!s.paused && <PauseLink storeId={s.id} />}
                  </span>
                </>
              )}
            </div>
          ))}
        </div>
        <div className="sec">
          {picked ? (
            <CheckDetail storeId={picked.storeId} store={picked.store} label={picked.label} cell={picked.cell} />
          ) : (
            <div className="ck-drawer">
              <span className="ck-meta">Pick a check to see every task with its time and who did it.</span>
            </div>
          )}
        </div>
      </div>
      <div className="ck-closedfold">
        <ClosedDaysAhead days={data.closedDays} />
      </div>
      <div style={{ padding: "12px 14px", borderTop: "1px solid var(--line)" }}>
        <Legend />
      </div>
    </>
  )
}

/** "Night" for today's check, "Night · Fri" when the tile still shows last night's. */
export function tileLabel(data: TodayData, s: TodayData["stores"][number], c: CellView, label: string): string {
  if (c.day === data.day) return label
  const top = s.week.find((w) => w.day === c.day)?.top
  return top ? `${label} · ${top}` : label
}

export function Tile({ label, cell, pressed, onClick }: { label: string; cell: CellView; pressed: boolean; onClick: () => void }) {
  const t = cell.tile
  return (
    <button type="button" className={`ck-tile${t.tone ? ` ck-tile--${t.tone}` : ""}`} aria-pressed={pressed} onClick={onClick}>
      <span className="ck-mono">{label}</span>
      <span className="ck-st" style={{ gap: 6 }}>
        <Glyph status={cell.status} small flagged={cell.flags.length > 0} />
        <b>{t.headline}</b>
      </span>
      {t.bar && (
        <span className="ck-bar" aria-hidden>
          <i style={{ width: `${Math.round((cell.progress ?? 0) * 100)}%` }} />
        </span>
      )}
      {t.meta && <span className="ck-meta">{t.meta}</span>}
      {t.sub && <span className="ck-meta">{t.sub}</span>}
    </button>
  )
}

export function ClosedToggle({ storeId, day, closed }: { storeId: string; day: string; closed: boolean }) {
  const { act, stateOf, busy } = useAct()
  const [outcome, setOutcome] = useState<Outcome>(null)
  return (
    <span className="ck-row">
      <button
        {...actMarks(stateOf("go"))}
        type="button"
        className="ck-link"
        disabled={busy}
        onClick={() =>
          act("go", async () => {
            const r = await setStoreClosed({ storeId, day, closed: !closed })
            setOutcome(r.ok ? null : { ok: false, text: r.error })
            return r
          })
        }
      >
        {closed ? "Closed today · reopen" : "Mark closed today"}
      </button>
      <OutcomeLine outcome={outcome} />
    </span>
  )
}

/** The store's checks are paused for training: say so on its card, with the way back. */
export function PausedNote({ storeId, since }: { storeId: string; since: string }) {
  const href = useSurfaceHref()
  const { act, stateOf, busy } = useAct()
  const [outcome, setOutcome] = useState<Outcome>(null)
  return (
    <div className="ck-pause" role="status">
      <b>Paused for training</b>
      <span className="ck-meta">
        {since}. Nothing counts as missed or late, nothing goes to Needs you, and the crew page is practice only.
      </span>
      <span className="ck-row">
        <button
          {...actMarks(stateOf("go"))}
          type="button"
          className="btn"
          disabled={busy}
          onClick={() =>
            act("go", async () => {
              const r = await setChecksPaused({ storeId, paused: false })
              setOutcome(r.ok ? null : { ok: false, text: r.error })
              return r
            })
          }
        >
          Resume checks
        </button>
        <Link className="ck-link" href={href(`/dashboard/stores/${storeId}`)}>
          Store settings
        </Link>
        <OutcomeLine outcome={outcome} />
      </span>
    </div>
  )
}

export function PauseLink({ storeId }: { storeId: string }) {
  const { act, stateOf, busy } = useAct()
  const [outcome, setOutcome] = useState<Outcome>(null)
  return (
    <>
      <button
        {...actMarks(stateOf("go"))}
        type="button"
        className="ck-link"
        disabled={busy}
        onClick={() =>
          act("go", async () => {
            const r = await setChecksPaused({ storeId, paused: true })
            setOutcome(r.ok ? null : { ok: false, text: r.error })
            return r
          })
        }
      >
        Pause for training
      </button>
      <OutcomeLine outcome={outcome} />
    </>
  )
}
