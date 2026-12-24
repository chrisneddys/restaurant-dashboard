import type { ActiveCheck, CrewDayRow, CrewView } from "@/lib/checks/crew"
import { shortStoreName } from "@/lib/checks/names"
import { CLOSING_SOON_MS } from "./crew-list"
import { useClock, type CrewClock } from "./crew-clock"
import { durationLabel, type Lang, type Tx } from "./crew-strings"
import { Icon, PracticeBanner, readTasks, Ring } from "./crew-bits"

const NONE = {}

/** The store page: one row per check, the open ones first. */
export function Home({
  view,
  t,
  lang,
  clock,
  notice,
  onStart,
}: {
  view: CrewView
  t: Tx
  lang: Lang
  clock: CrewClock
  notice: string | null
  onStart: (kind: string) => void
}) {
  const when = useClock(clock, (now) => {
    const day = new Date(now).toLocaleDateString(lang === "es" ? "es-US" : "en-US", {
      timeZone: "America/Los_Angeles",
      weekday: "long",
      month: "short",
      day: "numeric",
    })
    const time = new Date(now)
      .toLocaleTimeString("en-US", { timeZone: "America/Los_Angeles", hour: "numeric", minute: "2-digit" })
      .toLowerCase()
    return `${day} · ${time}`
  })
  const openOf = (r: CrewDayRow) => view.open.find((o) => o.kind === r.kind)
  const rows = [...view.rows.filter(openOf), ...view.rows.filter((r) => !openOf(r))]
  return (
    <div className="crw__pad crw__in">
      <p className="crw__mut crw__date">{when}</p>
      <h1 className="crw__disp">{shortStoreName(view.store.name)}</h1>
      {notice && (
        <div className="crw__ban warn" role="status">
          <Icon name="clock" />
          <span>{notice}</span>
        </div>
      )}
      {view.practice && !view.closedToday && <PracticeBanner t={t} />}
      {view.closedToday ? (
        <p className="crw__lead">{t.closedToday}</p>
      ) : (
        <div className="crw__checks">
          {rows.map((r) => (
            <CheckRow key={r.kind} row={r} open={openOf(r)} t={t} lang={lang} clock={clock} onStart={onStart} />
          ))}
        </div>
      )}
      {!view.active && !view.closedToday && (
        <p className="crw__mut">{view.next ? t.nextOpens(view.next.label[lang], view.next.opensLabel) : t.allDone}</p>
      )}
    </div>
  )
}

function CheckRow({
  row: r,
  open,
  t,
  lang,
  clock,
  onStart,
}: {
  row: CrewDayRow
  open: ActiveCheck | undefined
  t: Tx
  lang: Lang
  clock: CrewClock
  onStart: (kind: string) => void
}) {
  if (open) {
    const tasks = readTasks(open, NONE)
    return (
      <button type="button" className="crw__check" data-live="true" onClick={() => onStart(r.kind)}>
        <Ring n={tasks.done} of={tasks.total} size={58} />
        <span className="c">
          <span className="crw__disp">{r.label[lang]}</span>
          {open.practice ? <span className="crw__pill good">{t.practiceOpen}</span> : <OpenLine open={open} t={t} lang={lang} clock={clock} />}
          {open.chat.fresh > 0 && (
            <span className="crw__newm">
              <span className="crw__badge">{open.chat.fresh}</span> {t.newMessages(open.chat.fresh)}
            </span>
          )}
        </span>
        <span className="go">
          <Icon name="back" />
        </span>
      </button>
    )
  }
  const sent = r.doneAt && (r.status === "on_time" || r.status === "late")
  const allIn = r.autoClosed ? r.tasksDone === r.tasksTotal : Boolean(sent)
  const [tone, line] =
    r.autoClosed && r.doneAt
      ? [allIn ? "good" : "bad", t.closedItself(r.doneAt, r.tasksDone, r.tasksTotal)]
      : sent && r.doneBy
        ? ["", t.sentBy(r.doneAt!, r.doneBy)]
        : r.status === "missed"
          ? ["bad", t.missed]
          : r.status === "closed"
            ? ["", t.closedNow]
            : r.status === "off"
              ? ["", t.off]
              : ["", r.status === "paused" ? t.practiceFrom(r.opensLabel) : t.opensAt(r.opensLabel)]
  return (
    <button type="button" className="crw__check" data-live="false" disabled>
      <Ring n={allIn ? 1 : r.tasksDone} of={allIn ? 1 : r.tasksTotal} size={58}>
        {allIn ? <Icon name="tick" size={24} /> : undefined}
      </Ring>
      <span className="c">
        <span className="crw__disp">{r.label[lang]}</span>
        <span className={`crw__pill ${tone}`}>{line}</span>
      </span>
    </button>
  )
}

function OpenLine({ open, t, lang, clock }: { open: ActiveCheck; t: Tx; lang: Lang; clock: CrewClock }) {
  const canSubmit = useClock(clock, (now) => now >= open.submitFrom && now <= open.closesAt)
  const closing = useClock(clock, (now) => (open.closesAt - now <= CLOSING_SOON_MS ? durationLabel(open.closesAt - now, lang) : ""))
  return (
    <>
      <span className={`crw__pill ${closing ? "warn" : "good"}`}>{closing ? t.timeLeft(closing) : t.openNow}</span>
      <span className="crw__mut">{canSubmit ? t.submitBy(open.dueLabel) : t.submitBetween(open.submitFromLabel, open.dueLabel)}</span>
    </>
  )
}
