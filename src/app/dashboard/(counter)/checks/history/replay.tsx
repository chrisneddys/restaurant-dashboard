"use client"

import { useEffect, useEffectEvent, useRef, useState } from "react"
import type { CheckDetail } from "@/lib/checks/history-view"
import { minutesLabel } from "@/lib/checks/time"
import { Icon } from "../kit"

/** The whole shift plays in seven seconds, however long it was. */
const LASTS_MS = 7000
const RECENT = 4
const short = (min: number) => minutesLabel(Math.round(min)).replace(":00", "")

/**
 * The shift played back: a line crossing the hours, a lane per person with a
 * dot per tick, and the tasks showing up as they were ticked. The line, clock
 * and handle are moved directly on each frame; React only draws again when a
 * tick goes by.
 */
export function Replay({ d, total }: { d: CheckDetail; total: number }) {
  const r = d.replay
  const [playing, setPlaying] = useState(false)
  const [seen, setSeen] = useState(0)
  const at = useRef(0)
  const line = useRef<HTMLElement>(null)
  const clock = useRef<HTMLElement>(null)
  const hand = useRef<HTMLInputElement>(null)

  const show = (p: number) => {
    if (!r) return
    at.current = p
    const now = r.from + (r.to - r.from) * p
    const says = minutesLabel(Math.floor(now))
    if (line.current) line.current.style.transform = `translateX(${p * 100}%)`
    if (clock.current) clock.current.textContent = says
    if (hand.current) {
      hand.current.value = String(Math.round(p * 1000))
      hand.current.setAttribute("aria-valuetext", says)
    }
    setSeen(r.ticks.filter((t) => t.m <= now).length)
  }
  const frame = useEffectEvent((ms: number) => {
    const p = Math.min(1, at.current + ms / LASTS_MS)
    show(p)
    if (p >= 1) setPlaying(false)
  })
  useEffect(() => {
    if (!playing) return
    let last = performance.now()
    let id = requestAnimationFrame(function step(t) {
      frame(Math.max(0, t - last))
      last = t
      id = requestAnimationFrame(step)
    })
    // Nobody is watching a hidden tab.
    const onHide = () => document.hidden && setPlaying(false)
    document.addEventListener("visibilitychange", onHide)
    return () => {
      cancelAnimationFrame(id)
      document.removeEventListener("visibilitychange", onHide)
    }
  }, [playing])

  if (!r) return <p className="ckh-none">Nothing to replay. {d.log.length > 1 ? "No tick was left standing." : "Nothing was ticked on this check."}</p>

  const people = [...new Set(r.ticks.map((t) => t.by))]
  const pct = (m: number) => ((m - r.from) / (r.to - r.from)) * 100
  const gap = [30, 60, 120, 180, 240, 360].find((g) => (r.to - r.from) / g <= 5) ?? 480
  const hours: number[] = []
  for (let m = Math.ceil(r.from / gap) * gap; m <= r.to; m += gap) if (pct(m) > 5 && pct(m) < 95) hours.push(m)
  const did = people.map((p) => `${p} did ${r.ticks.filter((t) => t.by === p).length}`).join(", ")
  const n = r.ticks.length
  return (
    <div className="ckh-replay">
      <p className="ckh-say">
        {r.rush ? (
          <>
            <b className="ckk-warn">
              {r.rush.count === n ? `All ${n}` : r.rush.count} tasks were ticked in {r.rush.minutes} minute{r.rush.minutes === 1 ? "" : "s"} by {r.rush.by}.
            </b>{" "}
            That is too quick to have done them one by one.
          </>
        ) : (
          <>
            <b>{n === 1 ? `1 task at ${minutesLabel(Math.floor(r.ticks[0].m))}.` : `${n} tasks between ${minutesLabel(Math.floor(r.ticks[0].m))} and ${minutesLabel(Math.floor(r.ticks[n - 1].m))}.`}</b> {did}.
          </>
        )}
      </p>
      <div className="ckh-play">
        <button
          type="button"
          aria-label={playing ? "Pause" : "Play it back"}
          onClick={() => {
            if (!playing && at.current >= 1) show(0)
            setPlaying(!playing)
          }}
        >
          <Icon name={playing ? "pause" : "play"} />
        </button>
        <b ref={clock}>{minutesLabel(r.from)}</b>
        <span>
          {seen} of {Math.max(total, n)} done
          <small>Due {minutesLabel(Math.round(r.due))}</small>
        </span>
      </div>
      <div className="ckh-lanes">
        {people.map((p) => (
          <div key={p} className="ckh-lane">
            <span>{p}</span>
            <div>
              {r.ticks.map((t, i) => (t.by === p ? <i key={`${t.itemId}${i}`} className={i < seen ? "is-on" : undefined} style={{ left: `${pct(t.m)}%` }} title={`${minutesLabel(Math.floor(t.m))} ${t.item}`} /> : null))}
            </div>
          </div>
        ))}
        <div className="ckh-lane is-axis" aria-hidden>
          <span />
          <div>
            {hours.map((m) => (
              <em key={m} style={{ left: `${pct(m)}%` }}>
                {short(m)}
              </em>
            ))}
          </div>
        </div>
        <div className="ckh-head" aria-hidden>
          <s style={{ left: `${pct(r.due)}%` }} />
          <u ref={line} />
        </div>
      </div>
      <input
        ref={hand}
        className="ckh-hand"
        type="range"
        min={0}
        max={1000}
        defaultValue={0}
        aria-label="Move through the shift"
        onChange={(e) => {
          setPlaying(false)
          show(Number(e.target.value) / 1000)
        }}
      />
      {seen === 0 ? (
        <p className="ckh-hint">Press play to watch the shift, or drag the line.</p>
      ) : (
        <ul className="ckh-tasks">
          {r.ticks
            .slice(Math.max(0, seen - RECENT), seen)
            .reverse()
            .map((t) => (
              <li key={t.itemId} className="ckk-in">
                <span className="ckh-c">
                  <Icon name="ok" size={12} />
                </span>
                <span>
                  {t.item}
                  <small>
                    {minutesLabel(Math.floor(t.m))} · {t.by}
                  </small>
                </span>
              </li>
            ))}
        </ul>
      )}
      {d.log.length > 0 && (
        <details className="ckh-log">
          <summary>Every tick, untick and note ({d.log.length})</summary>
          <ol>
            {d.log.map((l) => (
              <li key={l.id}>
                <time>{l.at}</time>
                <span>
                  {l.undone ? `Unticked: ${l.text}` : l.text}
                  {l.note && <q>{l.note}</q>}
                  {l.by && <small>{l.by}</small>}
                </span>
              </li>
            ))}
          </ol>
        </details>
      )}
    </div>
  )
}
