import { useEffect, useLayoutEffect, useRef, useState } from "react"
import type { ActiveCheck, CrewItem } from "@/lib/checks/crew"
import type { CheckChat } from "@/lib/checks/message-types"
import { messageText } from "@/lib/checks/message-types"
import { useClock, type CrewClock } from "./crew-clock"
import { durationLabel, saidIn, type Lang, type Tx } from "./crew-strings"
import { Avatar, Icon, localText, PracticeBanner, Ring, stepsOf, type readTasks } from "./crew-bits"
import { StepList, TaskRow, type RowAction } from "./crew-row"
import type { TickState } from "./tick-queue"

/** In the last 15 minutes before a check closes itself, only what is left shows and the phone buzzes once. */
export const CLOSING_SOON_MS = 15 * 60_000

/** A task something asked to show: Next, or a card in the conversation. `n` counts up so asking twice plays twice. */
export type Goto = { id: string; n: number }
type Tasks = ReturnType<typeof readTasks>

/** The next open task after the one last shown, going round every section from the one on screen. */
export function nextOpenTask(a: ActiveCheck, tab: string, isDone: (id: string) => boolean, last: string | null): string | null {
  const at = Math.max(0, a.sections.findIndex((s) => s.id === tab))
  const all = [...a.sections.slice(at), ...a.sections.slice(0, at)].flatMap((s) => s.items)
  // Tapping Next again without doing the task moves on to the one after it.
  const from = last && !isDone(last) ? all.findIndex((i) => i.id === last) + 1 : 0
  const open = (i: CrewItem) => !isDone(i.id)
  return (all.slice(from).find(open) ?? all.find(open))?.id ?? null
}

export function CrewList({
  active,
  tasks,
  ticks,
  chat,
  who,
  t,
  lang,
  clock,
  tab,
  back,
  goto,
  stepsOpen,
  thumbs,
  left,
  leftMessages,
  canSubmit,
  closing,
  unread,
  sending,
  act,
  onTab,
  onStep,
  onMenu,
  onNext,
  onChat,
  onSubmit,
  onClearError,
}: {
  active: ActiveCheck
  tasks: Tasks
  ticks: TickState
  chat: CheckChat | null
  who: { name: string }
  t: Tx
  lang: Lang
  clock: CrewClock
  tab: string
  /** The section on screen is before the last one, so it slides in from the left. */
  back: boolean
  goto: Goto | null
  stepsOpen: Readonly<Record<string, boolean>>
  thumbs: Readonly<Record<string, string>>
  left: Array<{ name: string; items: string[] }>
  leftMessages: Array<{ name: string; n: number }>
  canSubmit: boolean
  closing: boolean
  unread: number
  sending: boolean
  act: (what: RowAction, item: CrewItem) => void
  onTab: (id: string) => void
  onStep: (item: CrewItem, k: number, text: string) => void
  onMenu: () => void
  onNext: () => void
  onChat: () => void
  onSubmit: () => void
  onClearError: () => void
}) {
  const { of, open } = tasks
  const current = active.sections.find((s) => s.id === tab) ?? active.sections[0]
  // What was open when the last 15 minutes began, or has been since. A row
  // this person ticks now stays where it is, so it can still be undone; one a
  // coworker ticks goes.
  const [lateOpen, setLateOpen] = useState<ReadonlySet<string> | null>(null)
  if (closing) {
    const now = active.sections.flatMap((s) => s.items.filter((i) => !of(i.id).done).map((i) => i.id))
    if (!lateOpen || now.some((id) => !lateOpen.has(id))) setLateOpen(new Set([...(lateOpen ?? []), ...now]))
  }

  const justDone = (id: string) => {
    const { waiting, mark } = of(id)
    return Boolean(lateOpen?.has(id)) && (waiting || mark?.by === who.name)
  }

  // Brings the task asked for to the middle of the screen, once its section is up.
  useEffect(() => {
    if (!goto) return
    const row = document.getElementById(`crw-t-${goto.id}`)
    const calm = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
    row?.scrollIntoView({ block: "center", behavior: calm ? "auto" : "smooth" })
    row?.querySelector<HTMLButtonElement>("button")?.focus({ preventScroll: true })
  }, [goto])

  /** The owner's last words on each task, for this check's day. */
  const notes = new Map(
    (chat?.messages ?? []).filter((m) => m.fromOwner && m.item && !m.extra && m.day === active.day).map((m) => [m.item!.id, m]),
  )
  const row = (i: CrewItem) => {
    const s = of(i.id)
    const steps = stepsOf(i, of)
    const note = notes.get(i.id)
    const showSteps = Boolean(steps && !s.done && stepsOpen[i.id])
    return (
      <TaskRow
        key={i.id}
        item={i}
        done={s.done}
        waiting={s.waiting}
        mark={s.mark}
        stuck={ticks.stuck}
        steps={steps?.total ?? 0}
        stepsDone={steps?.done ?? 0}
        open={showSteps}
        note={note ? messageText(note, lang).text : null}
        noteBy={note?.by ?? ""}
        thumb={thumbs[i.id]}
        pulse={goto?.id === i.id ? goto.n : 0}
        t={t}
        lang={lang}
        act={act}
      >
        {showSteps ? <StepList item={i} of={of} stuck={ticks.stuck} t={t} lang={lang} onStep={(k, text) => onStep(i, k, text)} /> : null}
      </TaskRow>
    )
  }

  const here = tasks.left.get(current?.id ?? "") ?? 0
  const upNext = here > 0 ? current : active.sections.find((s) => tasks.left.get(s.id))
  const nextSmall = !upNext
    ? ""
    : closing
      ? t.leftInAll(open)
      : (here > 0 ? t.leftIn : t.thenLeftIn)(tasks.left.get(upNext.id) ?? 0, localText(upNext, lang))
  const label = active.label[lang]
  const error = ticks.error === "offline" ? t.offline : saidIn(ticks.error, lang)

  return (
    <>
      <div className="crw__lh">
        <div className="crw__lhrow">
          <div className="grow">
            <h1 className="crw__disp">{label}</h1>
            <div className="crw__pills">
              {active.practice ? <span className="crw__pill">{t.practice}</span> : <TimeLeft active={active} t={t} lang={lang} clock={clock} warn={closing && open > 0} />}
              {ticks.stuck && <span className="crw__pill warn">{t.onPhone(ticks.queued)}</span>}
            </div>
          </div>
          <button type="button" className="crw__avs" aria-label={t.menu} aria-haspopup="dialog" onClick={onMenu}>
            <Avatar name={who.name} tone="me" />
            {active.people
              .filter((p) => p !== who.name)
              .slice(0, 2)
              .map((p) => (
                <Avatar key={p} name={p} tone="crew" />
              ))}
          </button>
          <Ring n={tasks.done} of={tasks.total} size={54}>
            <span role="status" aria-label={t.doneOf(tasks.done, tasks.total)}>
              {tasks.done}
              <span className="crw__of">/{tasks.total}</span>
            </span>
          </Ring>
        </div>
        {!closing && active.sections.length > 1 && <Tabs active={active} tasks={tasks} tab={current.id} t={t} lang={lang} onTab={onTab} />}
      </div>

      <div className="crw__body">
        {active.practice && <PracticeBanner t={t} />}
        {ticks.stuck && (
          <div className="crw__ban warn" role="status">
            <Icon name="noSignal" />
            <span>{t.noSignal}</span>
          </div>
        )}
        {left.map((o) => {
          const n = o.items.filter((id) => !of(id).done).length
          return n === 0 ? null : (
            <div key={o.name} className="crw__ban" role="status">
              <Avatar name={o.name} tone="crew" />
              <span>{t.leftBy(n, o.name)}</span>
            </div>
          )
        })}
        {leftMessages.map((o) => (
          <div key={o.name} className="crw__ban" role="status">
            <Avatar name={o.name} tone="crew" />
            <span>{t.leftMessages(o.n, o.name)}</span>
          </div>
        ))}
        {closing && open > 0 && (
          <div className="crw__ban warn" role="alert">
            <Icon name="clock" />
            <span>{t.closingSoon}</span>
          </div>
        )}
        {open === 0 && (
          <div className="crw__ban good" role="status">
            <Icon name="done" />
            <span>
              {t.allTasksDone} {canSubmit ? "" : t.comeBack(active.submitFromLabel)}
            </span>
          </div>
        )}
        {closing ? (
          active.sections.map((s) => {
            const show = s.items.filter((i) => open === 0 || !of(i.id).done || justDone(i.id))
            return show.length === 0 ? null : (
              <section key={s.id} aria-label={localText(s, lang)}>
                <h2 className="crw__shead">{localText(s, lang)}</h2>
                <ul>{show.map(row)}</ul>
              </section>
            )
          })
        ) : current ? (
          <section key={current.id} className={`crw__sec${back ? " back" : ""}`} aria-label={localText(current, lang)}>
            <ul>{current.items.map(row)}</ul>
            {here === 0 && open > 0 && <p className="crw__mut crw__secdone">{t.sectionDone}</p>}
          </section>
        ) : null}
      </div>

      <div className="crw__foot">
        {error && (
          <button type="button" className="crw__toast" role="alert" onClick={onClearError}>
            {error}
          </button>
        )}
        <div className="crw__bar">
          <button type="button" className="ms" aria-label={unread > 0 ? t.messagesNew(unread) : t.messages} onClick={onChat}>
            <Icon name="message" size={25} />
            <span>{t.messages}</span>
            {unread > 0 && (
              <span key={unread} className="crw__badge">
                {unread}
              </span>
            )}
          </button>
          {open > 0 ? (
            <button type="button" className="n" onClick={onNext}>
              {t.next}
              <small>{nextSmall}</small>
            </button>
          ) : !canSubmit ? (
            <button type="button" className="n" disabled>
              {t.allDoneShort}
              <small>{t.submitOpens(active.submitFromLabel)}</small>
            </button>
          ) : ticks.stuck ? (
            <button type="button" className="n" disabled>
              {t.readyToSubmit}
              <small>{t.waitingSignal}</small>
            </button>
          ) : (
            <button type="button" className="n ready" disabled={sending} onClick={onSubmit}>
              {sending ? t.sending : active.practice ? t.practiceSubmit : t.submitCheck(label)}
            </button>
          )}
        </div>
      </div>
    </>
  )
}

const HOUR = 3_600_000

function TimeLeft({ active, t, lang, clock, warn }: { active: ActiveCheck; t: Tx; lang: Lang; clock: CrewClock; warn: boolean }) {
  const left = useClock(clock, (now) => {
    const ms = active.closesAt - now
    // Hours are enough while there are many: "8 hr left" stays on one line.
    return ms <= 0 ? "" : durationLabel(ms > 3 * HOUR ? Math.floor(ms / HOUR) * HOUR : ms, lang)
  })
  return left ? (
    <span className={`crw__pill${warn ? " warn" : ""}`} role="timer">
      {t.timeLeft(left)}
    </span>
  ) : null
}

function Tabs({ active, tasks, tab, t, lang, onTab }: { active: ActiveCheck; tasks: Tasks; tab: string; t: Tx; lang: Lang; onTab: (id: string) => void }) {
  const box = useRef<HTMLDivElement>(null)
  const thumb = useRef<HTMLSpanElement>(null)
  // The tabs' words change with every tick and with the language, and they
  // wrap on a small phone, so the thumb is placed from where the tab landed.
  const words = active.sections.map((s) => `${localText(s, lang)}${tasks.left.get(s.id)}`).join()
  useLayoutEffect(() => {
    const place = () => {
      const on = box.current?.querySelector<HTMLElement>('[aria-pressed="true"]')
      const th = thumb.current
      if (!on || !th) return
      th.style.width = `${on.offsetWidth}px`
      th.style.height = `${on.offsetHeight}px`
      th.style.transform = `translate(${on.offsetLeft}px, ${on.offsetTop}px)`
    }
    place()
    if (typeof ResizeObserver === "undefined" || !box.current) return
    // The font arriving and the phone turning both move the tabs.
    const seen = new ResizeObserver(place)
    seen.observe(box.current)
    return () => seen.disconnect()
  }, [tab, words])
  return (
    <div ref={box} className="crw__tabs" role="group" aria-label={t.sections}>
      <span ref={thumb} className="th" aria-hidden />
      {active.sections.map((s) => {
        const left = tasks.left.get(s.id) ?? 0
        const name = localText(s, lang)
        return (
          <button key={s.id} type="button" aria-pressed={s.id === tab} aria-label={t.sectionTab(name, left)} onClick={() => onTab(s.id)}>
            {name} <em>{left > 0 ? left : <Icon name="tick" size={14} />}</em>
          </button>
        )
      })}
    </div>
  )
}
