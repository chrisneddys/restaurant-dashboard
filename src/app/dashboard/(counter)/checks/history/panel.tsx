"use client"

import { useEffect, useRef, useState, type ReactNode } from "react"
import dynamic from "next/dynamic"
import { LoadingBlock, useSurfaceHref } from "@/components/counter"
import { useOnPhone } from "@/components/counter/shell/use-surface"
import { IntentLink } from "@/components/counter/shell/intent-link"
import { Button, ButtonLink, Tabs } from "@/components/counter/ui"
import {
  dayShort, hasDetail, kindName, pickKey, pickOf, storeOf, timesMissed,
  type CheckDetail, type HistoryCell, type HistoryMonth, type Pick,
} from "@/lib/checks/history-view"
import { checkTaskHref, personHref } from "@/lib/counter/links"
import { Face, Icon } from "../kit"
import { CellRing, toneClass, TryAgain } from "./lists"
import { PhotosTab } from "./photos-tab"
import { PanelSkeleton } from "./skeleton"
import type { Reviewer } from "./use-review"

const Replay = dynamic(() => import("./replay").then((m) => m.Replay), { loading: () => <LoadingBlock /> })
const Messages = dynamic(() => import("./messages").then((m) => m.Messages), { loading: () => <LoadingBlock /> })

/** One check, opened: how it went, then its tabs. Beside the list on the desk, full screen on a phone. */
export function CheckPanel({ m, cell, siblings, detail, failed, retry, tab, onTab, onPick, onReach, onStep, stepReach, mark, review, onPhoto, onFind }: {
  m: HistoryMonth
  cell: HistoryCell
  /** The day's checks, for the strip on the desk. Empty on a phone. */
  siblings: HistoryCell[]
  detail: CheckDetail | undefined
  failed: boolean
  retry: () => void
  tab: string
  onTab: (tab: string) => void
  onPick: (p: Pick) => void
  onReach: (c: HistoryCell) => void
  /** Null when no problem is left to step to. */
  onStep: ((dir: 1 | -1) => void) | null
  stepReach: (dir: 1 | -1) => void
  /** A task to point at, from a note or a search. */
  mark: string | null
  review: Reviewer
  onPhoto: (photoId: string) => void
  /** A task named in a message, on its own day. */
  onFind: (itemId: string, day: string) => void
}) {
  const href = useSurfaceHref()
  const pick = pickOf(m, cell)
  const loaded = (draw: (d: CheckDetail) => ReactNode) => (failed ? <TryAgain onRetry={retry}>This check did not load.</TryAgain> : detail ? draw(detail) : <PanelSkeleton />)
  const sheet = useOnPhone()
  const tabs: Array<{ key: string; label: string; content: ReactNode }> = [
    { key: "tasks", label: "Tasks", content: loaded((d) => <TasksTab m={m} cell={cell} d={d} mark={mark} onWrite={() => onTab("messages")} />) },
    { key: "messages", label: "Messages", content: <Messages account={m.stores[0].id} today={m.today} storeId={pick.storeId} store={storeOf(m, cell)} kind={cell.kind} day={cell.day} sheet={sheet} onFind={onFind} onTasks={() => onTab("tasks")} /> },
    { key: "photos", label: "Photos", content: loaded((d) => <PhotosTab d={d} opened={!cell.unopened} review={review} onOpen={onPhoto} />) },
    { key: "replay", label: "Replay", content: loaded((d) => <Replay key={pickKey(d)} d={d} total={cell.total} />) },
  ]
  const on = tabs.find((t) => t.key === tab) ?? tabs[0]
  const step = (dir: 1 | -1, label: string, icon: "left" | "right") => (
    <button type="button" className="ckh-ic" aria-label={label} title={label} disabled={!onStep} onPointerEnter={() => stepReach(dir)} onPointerDown={() => stepReach(dir)} onClick={() => onStep?.(dir)}>
      <Icon name={icon} />
    </button>
  )
  return (
    <>
      {siblings.length > 1 && (
        <div className="ckh-strip" role="group" aria-label={`Checks on ${dayShort(cell.day)}`}>
          {siblings.map((c) => (
            <button key={`${c.s}${c.kind}`} type="button" aria-pressed={c === cell} onPointerEnter={() => onReach(c)} onPointerDown={() => onReach(c)} onClick={() => onPick(pickOf(m, c))}>
              <b>{storeOf(m, c)}</b>
              <small className={toneClass(c)}>
                {kindName(c.kind)}
                {c.word ? `, ${c.missed ? `${c.missed.length} left` : c.tone === "open" ? "open" : c.tone === "next" ? "later" : c.word.toLowerCase()}` : ""}
              </small>
            </button>
          ))}
        </div>
      )}
      <div className="ckk-head">
        <CellRing cell={cell} size={44} />
        <div>
          <b>
            {storeOf(m, cell)} · {kindName(cell.kind)}
          </b>
          <small>
            {cell.word && <span className={toneClass(cell)}>{cell.word}</span>}
            {cell.word ? ", " : ""}
            {dayShort(cell.day)}
            {cell.how ? `. ${cell.how}` : ""}
          </small>
        </div>
        <span className="ckh-steps">
          {step(1, "Previous problem", "left")}
          {step(-1, "Next problem", "right")}
        </span>
      </div>
      {hasDetail(cell) ? (
        <>
          <div className="ckh-tabs">
            <Tabs items={tabs} active={on.key} onSelect={onTab} label="What to see" />
          </div>
          <div className={on.key === "messages" ? "ckh-chat" : "ckk-scroll ckk-swap"} key={`${pickKey(pick)}${on.key}`}>
            {on.content}
          </div>
        </>
      ) : (
        <div className="ckh-quiet ckk-swap" key={pickKey(pick)}>
          {cell.tone === "open" ? (
            <>
              <p>This check is still open. It lives on Today until it closes.</p>
              <ButtonLink href={href("/dashboard/checks")} warm>
                Open it on Today
              </ButtonLink>
            </>
          ) : (
            <p>{cell.how}.</p>
          )}
        </div>
      )}
    </>
  )
}

/** Tasks shown before "Show all" on a check where nothing was done. */
const TOP_MISSED = 4

function TasksTab({ m, cell, d, mark, onWrite }: { m: HistoryMonth; cell: HistoryCell; d: CheckDetail; mark: string | null; onWrite: () => void }) {
  const href = useSurfaceHref()
  const [all, setAll] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (mark) root.current?.querySelector('[data-mark="1"]')?.scrollIntoView({ block: "center" })
  }, [mark])
  const nothing = cell.done === 0
  const short = nothing && !all && !d.notDone.some((t) => mark !== null && (t.item === mark || t.itemId === mark)) && d.notDone.length > TOP_MISSED
  const task = (t: { item: string; itemId: string | null }) => (
    <IntentLink className="lk-name" href={href(checkTaskHref({ storeId: d.storeId, kind: d.kind, item: t.itemId ?? t.item, day: d.day }))}>
      {t.item}
    </IntentLink>
  )
  return (
    <div ref={root}>
      {d.scheduled.length > 0 && (
        <div className="ckh-who">
          <b>Who was scheduled</b>
          {d.scheduled.map((p) => {
            const inside = (
              <>
                <Face name={p.name} />
                <span>
                  {p.name}
                  <small>{p.hours}</small>
                </span>
              </>
            )
            return p.crewId ? (
              <IntentLink key={p.name + p.hours} href={href(personHref(p.crewId))}>
                {inside}
              </IntentLink>
            ) : (
              <span key={p.name + p.hours}>{inside}</span>
            )
          })}
        </div>
      )}
      {d.notDone.length > 0 && (
        <>
          <h4 className="ckh-h ckk-bad">
            {nothing ? "Nothing was done" : "Not done"}
            <span>{d.notDone.length}</span>
          </h4>
          <ul className="ckh-tasks">
            {(short ? d.notDone.slice(0, TOP_MISSED) : d.notDone).map((t, i) => (
              <li key={`${t.itemId ?? t.item}${i}`} data-mark={mark && (t.item === mark || t.itemId === mark) ? 1 : undefined}>
                <span className="ckh-c is-no">
                  <Icon name="x" size={12} />
                </span>
                <span>
                  {task(t)}
                  {t.note && <q>{t.note}</q>}
                  <small>
                    {timesMissed(m, pickOf(m, cell), t.item)}
                  </small>
                </span>
              </li>
            ))}
          </ul>
          {short && (
            <div className="ckh-more">
              <Button onClick={() => setAll(true)}>Show all {d.notDone.length}</Button>
            </div>
          )}
          <div className="ckh-more">
            <Button onClick={onWrite}>Message the crew</Button>
          </div>
        </>
      )}
      {d.notDone.length === 0 && d.sections.length === 0 && <p className="ckh-none">{nothing ? "Nothing was ticked, and no task list was saved for this check." : "No task list was saved for this check."}</p>}
      {d.sections.map((s) => (
        <section key={s.name}>
          <h4 className="ckh-h">
            {s.name}
            <span>
              {s.done.length} of {s.total}
            </span>
          </h4>
          <ul className="ckh-tasks">
            {s.done.map((t, i) => (
              <li key={`${t.itemId ?? t.item}${i}`} data-mark={mark && (t.item === mark || t.itemId === mark) ? 1 : undefined}>
                <span className="ckh-c">
                  <Icon name="ok" size={12} />
                </span>
                <span>
                  {task(t)}
                  {t.note && <q>{t.note}</q>}
                  <small>
                    {t.at ? `${t.at} · ` : ""}
                    {t.crewId ? (
                      <IntentLink className="ckh-by" href={href(personHref(t.crewId))}>
                        {t.by}
                      </IntentLink>
                    ) : (
                      (t.by ?? "Crew")
                    )}
                    {t.late && <span className="ckk-warn"> · late</span>}
                  </small>
                </span>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  )
}
