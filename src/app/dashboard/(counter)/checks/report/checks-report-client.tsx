"use client"

import "@/styles/counter-checks-report.css"

import { useMemo, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from "react"
import { Section, useOnPhone, usePageChrome, useSurfaceHref } from "@/components/counter"
import { useUrlParam } from "@/components/counter/keep/use-url-param"
import { useCountUp } from "@/components/counter/motion/use-count-up"
import { Button, ButtonLink, Fold, Tabs, Tile, Tiles } from "@/components/counter/ui"
import {
  count, each, inStore, RANGES, reportSentence, reportView, SHORT_DAY, taskView, weekPanel, weekTitle,
  type CrewRow, type ReportPayload, type ReportRange, type ReportView, type SlipRow, type WeekCell,
} from "@/lib/checks/report-view"
import type { SectionSources } from "@/lib/counter/adapters/types"
import type { ChecksReportSections } from "@/lib/counter/adapters/checks-report"
import { checkDayHref, personHref } from "@/lib/counter/links"
import { dayLabel } from "@/lib/checks/time"
import { ChecksHead } from "../checks-head"
import { Face, Icon, PickRow, Ring, Split } from "../kit"
import { ReportSkeleton } from "./report-skeleton"
import { TaskPanel } from "./task-panel"

/**
 * Store checks, Checks report (owner-approved wireframe 2026-12-24): what
 * keeps slipping, on which night, and who does the work. The page holds 30
 * days of checks; every range, store, tab and pick is worked out here, so
 * nothing waits on the server. The same client draws the desk and the phone.
 */
export function ChecksReportClient({ sections }: { sections: SectionSources<ChecksReportSections> }) {
  usePageChrome({ leaf: "Checks report", askSuggestions: ["Which task gets missed most?"] })
  return (
    <>
      <ChecksHead sub="What the checks say" />
      <Section bare keep title="Checks report" data={sections.report} placeholder={<ReportSkeleton />}>
        {(p) => <Report p={p} />}
      </Section>
    </>
  )
}

const VIEWS = [
  { key: "tasks", label: "Tasks" },
  { key: "days", label: "Weekdays" },
  { key: "crew", label: "Crew" },
]
const RANGE_TABS = RANGES.map((r) => ({ key: String(r), label: `${r} days` }))
const TOP = 6

function Report({ p }: { p: ReportPayload }) {
  const phone = useOnPhone()
  const [rawRange, setRange] = useUrlParam("range", "30")
  const [store, setStore] = useUrlParam("store")
  const [rawTab, setTab] = useUrlParam("tab", "tasks")
  const [task, setTask] = useUrlParam("task")
  const [week, setWeek] = useUrlParam("week")
  const [who, setWho] = useUrlParam("who")
  const [all, setAll] = useState(false)
  // The weekday a task was opened from, so Back returns to it on a phone.
  const [from, setFrom] = useState("")
  // Going back to it opens a fresh screen: the phone's own back has just closed the last one.
  const [screen, setScreen] = useState(0)

  const range = (RANGES.find((r) => String(r) === rawRange) ?? 30) as ReportRange
  const tab = VIEWS.some((v) => v.key === rawTab) ? rawTab : "tasks"
  const v = useMemo(() => reportView(p, range, store), [p, range, store])
  const say = reportSentence(p, v)
  const storeTabs = useMemo(() => [{ key: "", label: "All" }, ...p.stores.map((s) => ({ key: s.id, label: s.name }))], [p.stores])

  const clear = () => {
    setTask("")
    setWeek("")
    setWho("")
    setAll(false)
    setFrom("")
  }
  const open = tab === "tasks" ? task !== "" : tab === "days" ? week !== "" : who !== ""
  const close = () => {
    if (!from) return clear()
    setTask("")
    setWeek(from)
    setTab("days")
    setFrom("")
    setScreen((n) => n + 1)
  }
  const showTask = (key: string) => {
    if (phone) setFrom(week)
    setWeek("")
    setTask(key)
    setTab("tasks")
  }

  const cell = v.week.find((c) => c.key === week) ?? v.worst
  const person = v.crew.find((c) => c.key === who) ?? v.crew[0]
  const picked = useMemo(() => {
    const key = task || v.rows[0]?.key
    return key ? (taskView(p, key, range) ?? (v.rows[0] ? taskView(p, v.rows[0].key, range) : null)) : null
  }, [p, task, range, v])

  const lists: Record<string, ReactNode> = {
    tasks: <Tasks p={p} v={v} current={phone ? "" : (picked?.key ?? "")} all={all} onAll={() => setAll(true)} onPick={setTask} />,
    days: <Weekdays p={p} v={v} current={cell} onPick={setWeek} />,
    crew: <Crew v={v} current={phone ? "" : (person?.key ?? "")} all={all} onAll={() => setAll(true)} onPick={setWho} />,
  }
  const panel =
    tab === "tasks" ? (picked ? <TaskPanel task={picked} /> : <Clean v={v} />)
    : tab === "days" ? <WeekPane p={p} v={v} cell={cell} onTask={showTask} />
    : person ? <PersonPane key={person.key} c={person} range={range} />
    : <p className="ckr-none">Nobody ticked a task in these {range} days.</p>

  return (
    <div className="ckr">
      <div className="ckr-top">
        {v.share && <Percent value={v.share.pct} />}
        <p className="ckr-say">
          {say.lead}
          {say.change && <span className={say.tone === "bad" ? "ckk-bad" : "ckk-good"}>{say.change}</span>}
          {say.end} {say.point && <b>{say.point}</b>}
        </p>
        <div className="ckr-range">
          <Tabs label="How far back" items={RANGE_TABS} active={String(range)} onSelect={(k) => { clear(); setRange(k) }} />
        </div>
      </div>
      <div className="ckr-bar">
        <Tabs label="View" items={VIEWS} active={tab} onSelect={(k) => { clear(); setTab(k) }} />
        {p.stores.length > 1 && <Tabs label="Store" items={storeTabs} active={v.store === null ? "" : store} onSelect={(k) => { clear(); setStore(k) }} />}
      </div>
      <Split
        key={screen}
        list={<div key={tab} className="ckr-list" onKeyDown={phone ? undefined : arrows}>{lists[tab]}</div>}
        open={open}
        title={tab === "tasks" ? "Task" : tab === "days" ? "Weekday" : "Crew"}
        onClose={close}
      >
        {panel}
      </Split>
      {phone && tab === "tasks" && v.rows.length === 0 && v.share && <Clean v={v} />}
      {v.numbers.due > 0 && <Numbers v={v} />}
    </div>
  )
}

/** Up and down move the pick through the list; on the weekday bars, all four arrows do. */
function arrows(e: KeyboardEvent<HTMLDivElement>) {
  const grid = (e.target as HTMLElement).closest(".ckr-week")
  const step = (grid ? { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 } : { ArrowUp: -1, ArrowDown: 1 })[e.key as "ArrowUp"]
  if (!step) return
  const items = [...e.currentTarget.querySelectorAll<HTMLButtonElement>(grid ? ".ckr-week button" : ".ckk-row")]
  const next = items[items.indexOf(e.target as HTMLButtonElement) + step]
  if (!next) return
  e.preventDefault()
  next.focus()
  next.click()
}

function Percent({ value }: { value: number }) {
  const shown = useCountUp(value)
  return (
    <b className="ckr-pct" role="img" aria-label={`${value}%`}>
      {Math.round(shown)}%
    </b>
  )
}

/** A thin bar under a row's words. It grows in once, then slides to a new length. */
function Bar({ part, index, good }: { part: number; index: number; good?: boolean }) {
  return (
    <span className={`ckr-meter${good ? " is-good" : ""}`} aria-hidden>
      <i className="ckk-grow" style={{ transform: `scaleX(${part.toFixed(3)})`, "--i": Math.min(index, 8) } as CSSProperties} />
    </span>
  )
}

function Slip({ r, index, most, current, onPick }: { r: SlipRow; index: number; most: number; current?: boolean; onPick: (key: string) => void }) {
  return (
    <PickRow
      index={index}
      title={r.title}
      sub={<>{r.sub}<Bar part={r.n / most} index={index} /></>}
      end={<span className="ckr-n"><b className="ckk-bad">{r.n}</b>of {r.of} {r.unit}</span>}
      current={current}
      onClick={() => onPick(r.key)}
    />
  )
}

const nothing = (p: ReportPayload, v: ReportView) => (v.share ? `Every task got done${inStore(v, p)} in these ${v.range} days.` : `No check was due${inStore(v, p)} in these ${v.range} days.`)

function Tasks({ p, v, current, all, onAll, onPick }: { p: ReportPayload; v: ReportView; current: string; all: boolean; onAll: () => void; onPick: (key: string) => void }) {
  if (v.rows.length === 0) return <p className="ckr-none">{nothing(p, v)}</p>
  // A picked task further down the list is always on show.
  const every = all || v.rows.findIndex((r) => r.key === current) >= TOP
  return (
    <>
      {v.rows.slice(0, every ? undefined : TOP).map((r, i) => (
        <Slip key={r.key} r={r} index={i} most={v.rows[0].n} current={r.key === current} onPick={onPick} />
      ))}
      {!every && v.rows.length > TOP && <Button className="ckr-all" onClick={onAll}>Show all {v.rows.length}</Button>}
    </>
  )
}

function Weekdays({ p, v, current, onPick }: { p: ReportPayload; v: ReportView; current: WeekCell; onPick: (key: string) => void }) {
  const at = v.week.indexOf(current)
  return (
    <>
      <p className="ckr-lead">
        {v.left === 0 ? nothing(p, v) : (
          <>
            <b>{weekTitle(v.worst)} is the weak one.</b> It has {v.worst.left === v.left ? `all ${v.left}` : `${v.worst.left} of the ${v.left}`} missed tasks{inStore(v, p)}.
          </>
        )}
      </p>
      <div className="ckr-week">
        {([0, 1] as const).map((k) => (
          <div key={k} className="ckr-week__row">
            <h3>{k === 0 ? "Morning" : "Night"}</h3>
            {v.week.filter((c) => c.k === k).map((c) => (
              <button
                key={c.key}
                type="button"
                aria-pressed={c === current}
                aria-label={`${weekTitle(c)}, ${c.checks.length === 0 ? "none due" : c.left > 0 ? `${c.left} left undone` : "all done"}`}
                onClick={() => onPick(c.key)}
              >
                <span className="ckr-col" style={{ "--v": (c.left / (v.worst.left || 1)).toFixed(3), "--i": c.weekday } as CSSProperties} aria-hidden>
                  {c.left > 0 ? (
                    <>
                      <span className={`ckr-col__fill${c === v.worst ? " is-top" : ""}`}><i className="ckk-rise" /></span>
                      <b>{c.left}</b>
                    </>
                  ) : c.checks.length > 0 ? <em><Icon name="ok" size={14} /></em> : null}
                </span>
                {SHORT_DAY[c.weekday]}
              </button>
            ))}
          </div>
        ))}
        <i className="ckr-week__ring" style={{ "--c": at % 7, "--r": Math.floor(at / 7) } as CSSProperties} aria-hidden />
      </div>
    </>
  )
}

function Crew({ v, current, all, onAll, onPick }: { v: ReportView; current: string; all: boolean; onAll: () => void; onPick: (key: string) => void }) {
  if (v.crew.length === 0) return <p className="ckr-none">Nobody ticked a task in these {v.range} days.</p>
  const every = all || v.crew.findIndex((c) => c.key === current) >= 8
  return (
    <>
      {v.crew.slice(0, every ? undefined : 8).map((c, i) => (
        <PickRow
          key={c.key}
          index={i}
          lead={<Face name={c.name} />}
          title={c.name}
          sub={<>{c.stores}<Bar part={c.tasks / v.crew[0].tasks} index={i} good /></>}
          end={<span className="ckr-n"><b>{c.tasks}</b>{c.tasks === 1 ? "task" : "tasks"} done</span>}
          current={c.key === current}
          onClick={() => onPick(c.key)}
        />
      ))}
      {!every && v.crew.length > 8 && <Button className="ckr-all" onClick={onAll}>Show all {v.crew.length}</Button>}
    </>
  )
}

/** Nothing slipped: say so, and name the last check that ran late if one did. */
function Clean({ v }: { v: ReportView }) {
  const href = useSurfaceHref()
  if (!v.share) return <p className="ckr-none">Nothing to show for these days.</p>
  return (
    <div className="ckr-clean ckk-in">
      <span><Icon name="ok" size={28} /></span>
      {v.lastLate ? (
        <>
          <p>
            <b>{v.lastLate.title} finished late on {dayLabel(v.lastLate.day)}.</b>
            <br />
            Every task on it was done.
          </p>
          <ButtonLink href={href(checkDayHref(v.lastLate))}>See that check</ButtonLink>
        </>
      ) : <p><b>Nothing late either.</b></p>}
    </div>
  )
}

function WeekPane({ p, v, cell, onTask }: { p: ReportPayload; v: ReportView; cell: WeekCell; onTask: (key: string) => void }) {
  const phone = useOnPhone()
  const [more, setMore] = useState("")
  const w = useMemo(() => weekPanel(p, v, cell), [p, v, cell])
  const every = more === cell.key
  return (
    <>
      <div className="ckk-head">
        {!phone && w.of > 0 && <Ring done={w.done} total={w.of} tone={w.left > 0 ? "bad" : undefined} size={44} />}
        <div>
          <b>{w.title}</b>
          <small>
            {w.of === 0 ? "No check was due" : w.left > 0 ? <><span className="ckk-bad">{count(w.left, "task")} left undone</span>, {w.done} of {w.of} done</> : `All ${w.of} tasks done`}
          </small>
        </div>
      </div>
      <div className="ckk-scroll">
        <div key={cell.key} className="ckk-swap">
          <div className="ckr-dates">
            {w.dates.map((d) => (
              <div key={d.day} className={d.left > 0 ? "is-bad" : undefined}>
                <small>{d.label}</small>
                <b>{d.left > 0 ? `${d.left} left` : "All done"}</b>
              </div>
            ))}
          </div>
          {w.where && <p className="ckr-where">{w.where}</p>}
          {w.rows.length > 0 ? (
            <>
              <h4 className="ckr-h">What slips</h4>
              <div className="ckr-slips">
                {w.rows.slice(0, every ? undefined : 5).map((r, i) => <Slip key={r.key} r={r} index={i} most={w.rows[0].n} onPick={onTask} />)}
              </div>
              {!every && w.rows.length > 5 && <Button className="ckr-all" onClick={() => setMore(cell.key)}>Show all {w.rows.length}</Button>}
            </>
          ) : w.of > 0 && <p className="ckr-none">Nothing slipped on {w.title.replace(/(night|morning)$/, each(cell.k, 2))}.</p>}
        </div>
      </div>
    </>
  )
}

function PersonPane({ c, range }: { c: CrewRow; range: number }) {
  const href = useSurfaceHref()
  const [more, setMore] = useState(false)
  return (
    <>
      <div className="ckk-head">
        <Face name={c.name} size={44} />
        <div>
          <b>{c.name}</b>
          <small>{c.stores}, last {range} days</small>
        </div>
      </div>
      <div className="ckk-scroll">
        <div className="ckk-swap">
          <div className="ckr-stats">
            <div><b>{c.checks}</b><small>{c.checks === 1 ? "check" : "checks"}</small></div>
            <div><b>{c.tasks}</b><small>{c.tasks === 1 ? "task" : "tasks"} done</small></div>
            <div><b className={c.late > 0 ? "ckk-warn" : undefined}>{c.late}</b><small>late {c.late === 1 ? "check" : "checks"}</small></div>
          </div>
          <div className="ckr-facts">
            {(["Morning", "Night"] as const).map((k, i) => (
              <div key={k}>
                <small>{k}, usual time</small>
                <b>{c.hours[i] ?? "Not on it"}</b>
              </div>
            ))}
          </div>
          <h4 className="ckr-h">Does most</h4>
          <ul className="ckr-most">
            {c.most.slice(0, more ? undefined : 5).map((m, i) => (
              <li key={m.text} className="ckk-in" style={{ animationDelay: `calc(${Math.min(i, 8)} * var(--ct-dur-step))` }}>
                <span>{m.text}</span>
                <b>{count(m.times, "time")}</b>
              </li>
            ))}
          </ul>
          <div className="ckr-acts">
            {!more && c.most.length > 5 && <Button onClick={() => setMore(true)}>Show all {c.most.length}</Button>}
            {c.id && <ButtonLink href={href(personHref(c.id))}>Open their page</ButtonLink>}
          </div>
        </div>
      </div>
    </>
  )
}

/** The counts behind the sentence, for when someone wants them. */
function Numbers({ v }: { v: ReportView }) {
  const n = v.numbers
  return (
    <div className="ckr-more">
      <Fold summary="More numbers">
        <Tiles>
          <Tile value={n.due} label={n.due === 1 ? "check due" : "checks due"} />
          <Tile value={n.complete} label="all done" tone="good" />
          {/* A count of nothing says nothing: only what happened gets a tile. */}
          {n.partial > 0 && <Tile value={n.partial} label="some missed" tone="warn" />}
          {n.missed > 0 && <Tile value={n.missed} label="not started" tone="bad" />}
          {n.late > 0 && <Tile value={n.late} label="done late" tone="warn" />}
          {n.rushed > 0 && <Tile value={n.rushed} label="ticked in a rush" tone="warn" />}
          {n.sentBack > 0 && <Tile value={n.sentBack} label={n.sentBack === 1 ? "photo sent back" : "photos sent back"} />}
        </Tiles>
        {v.flags.length > 0 && (
          <>
            <h4 className="ckr-h">Most notes from the crew</h4>
            <ul className="ckr-most">
              {v.flags.map((f) => (
                <li key={f.key}>
                  <span>{f.item}{v.store === null && <small> {f.store}</small>}</span>
                  <b>{count(f.times, "time")}</b>
                </li>
              ))}
            </ul>
          </>
        )}
      </Fold>
    </div>
  )
}
