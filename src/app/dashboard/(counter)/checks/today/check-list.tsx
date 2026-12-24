"use client"

import { useLayoutEffect, useRef } from "react"
import { Count } from "@/components/counter/ui"
import { shortStoreName } from "@/lib/checks/names"
import type { CellView, TodayData } from "@/lib/counter/adapters/checks"
import { Icon } from "./icons"
import type { Chats } from "./use-chats"
import { checkWords, countOf, lastLine, slideIn, taskSections, type Pick, type Store } from "./view"

/** The week as seven days to tap, and every store's Night and Morning for the picked one. */

/** Tasks done as a ring round the number; a tick when they all are. Its arc moves when the count does. */
export function Ring({ cell, n }: { cell: CellView; n: { done: number; total: number } }) {
  const full = cell.tile.tone === "ok" && n.done >= n.total
  const tone = cell.tile.tone === "miss" || cell.overdue ? "bad" : full ? (cell.problem ? "late" : "ok") : cell.live ? "open" : "none"
  const share = full ? 1 : n.total > 0 ? n.done / n.total : 0
  return (
    <span className="cks-ring" data-tone={tone} aria-hidden>
      <svg viewBox="0 0 44 44">
        <circle cx="22" cy="22" r="19" />
        <circle className="v" cx="22" cy="22" r="19" pathLength={100} strokeDasharray={100} strokeDashoffset={100 - share * 100} data-zero={share === 0 || undefined} />
      </svg>
      <b>{full ? <Icon name="tick" /> : tone === "none" && n.done === 0 ? "" : n.done}</b>
    </span>
  )
}

const TONE_WORDS = { now: "open now", bad: "something was missed", late: "one was late", ok: "all sent on time" } as const

export function DayStrip({ data, day, onDay }: { data: TodayData; day: string; onDay: (day: string) => void }) {
  return (
    <div className="cks-days" role="group" aria-label="Day">
      {data.days.map((d) => (
        <button key={d.day} type="button" aria-pressed={d.day === day} onClick={() => onDay(d.day)}>
          <span>{d.top}</span>
          <b>{d.date}</b>
          <i data-tone={d.tone ?? undefined} />
          <span className="sr-only">{d.tone ? TONE_WORDS[d.tone] : "nothing was due"}</span>
        </button>
      ))}
    </div>
  )
}

export function CheckList({
  data,
  stores,
  day,
  current,
  picked,
  chats,
  onPick,
}: {
  data: TodayData
  stores: Store[]
  day: string
  /** The day being worked now: only there do the messages show, since a conversation runs on from day to day. */
  current: boolean
  picked: Pick | null
  chats: Chats
  onPick: (p: Pick) => void
}) {
  const box = useRef<HTMLDivElement>(null)
  const was = useRef(day)
  // A later day comes in from the right, an earlier one from the left. The rows
  // stay, so each ring turns from one day's count to the next.
  useLayoutEffect(() => {
    if (was.current === day) return
    slideIn(box.current, day > was.current ? 22 : -22, 0)
    was.current = day
  }, [day])
  return (
    <div className="cks-list" ref={box}>
      {stores.map((s) => (
        <section key={s.id} aria-label={shortStoreName(s.name)}>
          <h3>
            {shortStoreName(s.name)}
            <small>{s.preOpen ? "Not open yet" : s.rate7 === null ? "" : `${s.rate7}% on time`}</small>
          </h3>
          {s.preOpen ? (
            <p className="cks-off">Its checks start on their own when the store is set to Open in store settings.</p>
          ) : (
            data.columns
              .map((col, i) => ({ col, cell: s.week.find((w) => w.day === day)?.cells[i] }))
              .reverse()
              .map(({ col, cell }) =>
                cell ? (
                  <Row
                    key={col.kind}
                    label={col.label}
                    cell={cell}
                    chat={chats.chatOf(s.id, col.kind)}
                    talk={current}
                    on={picked?.storeId === s.id && picked.kind === col.kind}
                    onClick={() => onPick({ storeId: s.id, day, kind: col.kind })}
                  />
                ) : (
                  <p key={col.kind} className="cks-off">
                    {col.label}: not set up
                  </p>
                ),
              )
          )}
        </section>
      ))}
    </div>
  )
}

function Row({ label, cell, chat, talk, on, onClick }: { label: string; cell: CellView; chat: ReturnType<Chats["chatOf"]>; talk: boolean; on: boolean; onClick: () => void }) {
  const n = countOf(cell, taskSections(cell, chat))
  const words = checkWords(cell, n)
  const last = talk ? chat.messages.at(-1) : undefined
  const unread = talk ? chat.unread : 0
  return (
    <button type="button" className="cks-row" aria-current={on || undefined} data-new={unread > 0 || undefined} onClick={onClick}>
      <Ring cell={cell} n={n} />
      <span className="cks-row__x">
        <span className="cks-row__t">
          <b>{label}</b> <span className={words.bad ? "bad" : undefined}>{words.text}</span>
        </span>
        {last && <span className="cks-row__p">{lastLine(last)}</span>}
      </span>
      <Count n={unread} />
    </button>
  )
}
