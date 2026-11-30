"use client"

import { useRef, useState } from "react"
import { ModalDialog } from "@/components/counter/modal-dialog"
import { Answer, BigNumber, BigNumbers, Button, ButtonRow, Notice, Status, useAct, type StatusTone } from "@/components/counter/ui"
import type { ScreenRow, ScreensData } from "@/lib/counter/adapters/screens"
import { identifyScreen, updateTvNow } from "@/lib/counter/actions/screens"
import { plural } from "./screens-client"

/**
 * The Screens page's TVs tab: which app and menu player each TV runs, which
 * are behind, and Update now for one TV. A TV on the app from before
 * 2026-11-30 reports no versions and can't update itself: it needs the new
 * app installed once. A TV that undid an update waits for the next version
 * (shell-html.ts), so it offers no Update now either.
 */

const SHOWN = 8

type Kind = "current" | "behind" | "old-app" | "undone" | "off" | "waiting"

function kindOf(s: ScreenRow, latest: ScreensData["latest"]): Kind {
  if (s.state === "off") return "off"
  // Paired but never checked in: it has said nothing yet, old app or new.
  if (s.state === "waiting") return "waiting"
  // A browser showing /tv has a player and no app; only a Samsung app from before reports neither.
  if (!s.app && !s.player) return "old-app"
  if (s.skipped) return "undone"
  return s.player === latest.player ? "current" : "behind"
}

const LOOK: Record<Kind, { tone: StatusTone; words: string }> = {
  current: { tone: "good", words: "Up to date" },
  behind: { tone: "warn", words: "Behind" },
  "old-app": { tone: "wait", words: "Old app" },
  undone: { tone: "bad", words: "Update undone" },
  off: { tone: "bad", words: "Off" },
  waiting: { tone: "wait", words: "Not seen yet" },
}

function versions(s: ScreenRow): string {
  if (!s.app) return s.player ? `Player ${s.player}, in a browser` : "Old app, no versions reported"
  return `App ${s.app} · player ${s.player ?? "?"}`
}

function when(iso: string): string {
  return new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })
}

export function TvsTab({ screens, latest, fullName }: {
  screens: ScreenRow[]
  latest: ScreensData["latest"]
  fullName: (s: ScreenRow) => string
}) {
  const [openId, setOpenId] = useState<string | null>(null)
  const [all, setAll] = useState(false)
  const kinds = screens.map((s) => ({ s, kind: kindOf(s, latest) }))
  const current = kinds.filter((k) => k.kind === "current").length
  const old = kinds.filter((k) => k.kind === "old-app")
  const behind = kinds.filter((k) => k.kind === "behind")
  const undone = kinds.filter((k) => k.kind === "undone")
  const open = screens.find((s) => s.id === openId) ?? null
  const shown = all ? kinds : kinds.slice(0, SHOWN)

  let sentence: string
  if (screens.length === 0) sentence = "No TVs yet."
  else if (old.length === 1) sentence = `${fullName(old[0].s)} needs the new app installed once. After that, it updates itself.`
  else if (old.length) sentence = `${plural(old.length, "TV")} need the new app installed once. After that, they update themselves.`
  else if (behind.length) sentence = `${fullName(behind[0].s)} is on player ${behind[0].s.player}; the newest is ${latest.player}.${behind.length > 1 ? ` ${behind.length - 1} more ${behind.length === 2 ? "is" : "are"} behind.` : ""}`
  else if (undone.length) sentence = `An update didn't start on ${fullName(undone[0].s)}. It's back on the last menu.`
  else if (current === screens.length) sentence = `Every TV is on the newest version (player ${latest.player}). Nothing needs you.`
  else sentence = `${current} of ${plural(screens.length, "TV")} on the newest version. The rest are off or haven't checked in yet.`

  return (
    <div className="sc-tvs-tab">
      <Answer>{sentence}</Answer>
      {screens.length ? (
        <BigNumbers>
          <BigNumber label="On the newest version" value={`${current} of ${screens.length}`} />
          <BigNumber label="Newest player" value={latest.player} />
          {latest.app ? <BigNumber label="Newest app" value={latest.app} /> : null}
        </BigNumbers>
      ) : null}
      {screens.length ? (
        <ul className="sc-tvrows">
          {shown.map(({ s, kind }) => (
            <li key={s.id}>
              <button type="button" className="sc-tvrow" aria-label={`${fullName(s)}, ${LOOK[kind].words}`} onClick={() => setOpenId(s.id)}>
                <span className="sc-tvrow__name">
                  <b>{fullName(s)}</b>
                  <span className="sc-sub">{versions(s)}</span>
                </span>
                <Status tone={LOOK[kind].tone} plain>{LOOK[kind].words}</Status>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {!all && kinds.length > SHOWN ? (
        <ButtonRow>
          <Button variant="quiet" onClick={() => setAll(true)}>Show all {kinds.length}</Button>
        </ButtonRow>
      ) : null}
      {open ? <TvVersions key={open.id} s={open} kind={kindOf(open, latest)} latest={latest} name={fullName(open)} onClose={() => setOpenId(null)} /> : null}
    </div>
  )
}

function TvVersions({ s, kind, latest, name, onClose }: {
  s: ScreenRow
  kind: Kind
  latest: ScreensData["latest"]
  name: string
  onClose: () => void
}) {
  const { act, stateOf, error } = useAct()
  return (
    <ModalDialog
      className="sc-dlg"
      aria-labelledby="sc-tvv-title"
      onClose={onClose}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div className="sc-dlg__in">
        <div className="sc-dlg__h">
          <h1 id="sc-tvv-title">{name}</h1>
          <button type="button" className="sc-icon" aria-label="Close" onClick={onClose}>✕</button>
        </div>
        {kind === "old-app" ? (
          <p className="sc-tvv__note">This TV has the app from before TVs updated themselves. It needs the new app installed once, from a computer on the store Wi-Fi. After that it updates by itself.</p>
        ) : null}
        {kind === "undone" ? (
          <Notice tone="bad">{`Player ${s.skipped} didn't start on this TV. It went back to player ${s.player} and stays there until the next version. Check for changes now on the TV's remote tries it again.`}</Notice>
        ) : null}
        {kind === "behind" ? <p className="sc-tvv__note">{`On player ${s.player}; the newest is ${latest.player}. It updates at its next check-in, or now.`}</p> : null}
        {kind === "off" ? <Notice tone="bad">This TV is off. It updates by itself once it's back on.</Notice> : null}

        <dl className="sc-kv">
          <div><dt>App</dt><dd>{s.app ?? "Old app"}</dd></div>
          <div><dt>Menu player</dt><dd>{s.player ?? "Not reported"}</dd></div>
          <div><dt>Last check-in</dt><dd>{s.lastSeenAt ? when(s.lastSeenAt) : "Not yet"}</dd></div>
          <div><dt>The TV says</dt><dd>{s.device ?? "Nothing yet"}</dd></div>
        </dl>

        <ButtonRow>
          {kind === "behind" ? (
            <HoldButton state={stateOf("update")} onFire={() => act("update", () => updateTvNow(s.id), { done: "Asked" })}>Update now</HoldButton>
          ) : null}
          <Button state={stateOf("name")} onClick={() => act("name", () => identifyScreen(s.id), { done: "On the TV" })}>Show its name on the TV</Button>
        </ButtonRow>
        {error ? <p className="sc-sub" role="alert">{error === "network" ? "Couldn't reach the server. Try again." : error}</p> : null}

        <section aria-label="Updates">
          <h2 className="sc-tvv__h2">Updates</h2>
          {s.history.length ? (
            <ul className="sc-hist">
              {s.history.map((h) => (
                <li key={h.at}>
                  <span className="sc-sub">{when(h.at)}</span>
                  <span>{`Updated to app ${h.app ?? "?"} · player ${h.player ?? "?"}`}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="sc-sub">No updates recorded yet.</p>
          )}
        </section>
      </div>
    </ModalDialog>
  )
}

/**
 * Update now. A tap on a mouse or keyboard; on a touch screen it has to be
 * held for a moment, so a brush in a pocket can't restart a menu board.
 */
function HoldButton({ children, onFire, state }: { children: string; onFire: () => void; state: ReturnType<ReturnType<typeof useAct>["stateOf"]> }) {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const touched = useRef(false)
  const [holding, setHolding] = useState(false)
  const stop = () => {
    if (timer.current) clearTimeout(timer.current)
    timer.current = null
    setHolding(false)
  }
  return (
    <Button
      variant="primary"
      state={state}
      className="sc-hold"
      data-holding={holding ? "" : undefined}
      aria-label={children}
      onPointerDown={(e) => {
        touched.current = e.pointerType === "touch"
        if (!touched.current) return
        setHolding(true)
        timer.current = setTimeout(() => {
          stop()
          onFire()
        }, 900)
      }}
      onPointerUp={stop}
      onPointerLeave={stop}
      onPointerCancel={stop}
      onClick={() => {
        // The click a touch makes is not a press: the hold is. A click with no touch before it
        // (mouse, keyboard, screen reader) is.
        if (touched.current) {
          touched.current = false
          return
        }
        onFire()
      }}
    >
      {holding ? "Keep holding…" : children}
    </Button>
  )
}
