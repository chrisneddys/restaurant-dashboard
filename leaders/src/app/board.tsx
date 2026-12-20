"use client"

import { useEffect, useEffectEvent, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react"
import { createPortal } from "react-dom"
import { useRouter } from "next/navigation"
import { Answer, Button, ModalDialog } from "@/components/ui"
import type { LeaderSeatRow, LeadersData, LeaderStore } from "@/lib/load"
import {
  addLeaderPerson,
  placeLeader,
  removeLeaderPerson,
  savePerson,
  setSeatNote,
  type LeaderResult,
} from "./actions"
import {
  JOBS,
  LEADER_CRITERIA,
  LEADER_ROLES,
  MAX_NOTE_CHARS,
  SCORE_WORDS,
  averageScore,
  nameKey,
  scoreTone,
  seatKeys,
  type BoardPerson,
  type Scores,
} from "@/lib/leaders"

/**
 * Who runs each store. Every store's seats side by side, everyone who could
 * fill them in a list beside (above, on a phone). Drag a face onto a seat, or
 * tap a face then a seat, or tap an empty seat and pick from a list. Tap a
 * name to score them and keep a note. Changes save as they are made and
 * everyone with the PIN sees the same board.
 */
type SeatId = { storeId: string; role: string; slot: number }
const seatId = (s: SeatId) => `${s.storeId}|${s.role}|${s.slot}`
const parseSeat = (v: string): SeatId | null => {
  const [storeId, role, slot] = v.split("|")
  return storeId && role && slot ? { storeId, role, slot: Number(slot) } : null
}

type Drag = { key: string; from: SeatId | null; sx: number; sy: number; x: number; y: number; live: boolean }
type Dialog =
  | { kind: "person"; key: string }
  | { kind: "add" }
  | { kind: "pick"; seat: SeatId }
  | { kind: "note"; seat: SeatId }
  | null

function seatMap(rows: LeaderSeatRow[]): Map<string, LeaderSeatRow> {
  return new Map(rows.map((r) => [seatId(r), r]))
}

function lower(label: string): string {
  return label.replace(/^[A-Z][a-z]/, (m) => m.toLowerCase())
}

function listWords(items: string[]): string {
  return items.length > 2 ? `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}` : items.join(" and ")
}

export function Board({ data }: { data: LeadersData }) {
  // Saved changes come back through the page's data; until then the board
  // shows what was just done. A new `data` replaces the local copy.
  const [src, setSrc] = useState(data)
  const [seats, setSeats] = useState(() => seatMap(data.seats))
  const [people, setPeople] = useState(data.people)
  if (src !== data) {
    setSrc(data)
    setSeats(seatMap(data.seats))
    setPeople(data.people)
  }

  const [q, setQ] = useState("")
  const [filter, setFilter] = useState("all")
  const [sort, setSort] = useState<"az" | "score">("az")
  const [picked, setPicked] = useState<string | null>(null)
  const [drag, setDrag] = useState<Drag | null>(null)
  const [hover, setHover] = useState<string | null>(null)
  const [dialog, setDialog] = useState<Dialog>(null)
  const [error, setError] = useState<string | null>(null)

  // Someone else may have moved people since this page loaded: fetch the
  // board again when the page comes back into view, and every 30 seconds
  // while it is open, but never in the middle of a drag or an open dialog.
  const router = useRouter()
  const busy = drag !== null || dialog !== null
  const refresh = useEffectEvent(() => {
    if (!busy && document.visibilityState === "visible") router.refresh()
  })
  useEffect(() => {
    const t = setInterval(refresh, 30_000)
    const onShow = () => refresh()
    document.addEventListener("visibilitychange", onShow)
    window.addEventListener("focus", onShow)
    return () => {
      clearInterval(t)
      document.removeEventListener("visibilitychange", onShow)
      window.removeEventListener("focus", onShow)
    }
  }, [])

  const byKey = useMemo(() => new Map(people.map((p) => [p.key, p])), [people])
  const storeById = useMemo(() => new Map(data.stores.map((s) => [s.id, s])), [data.stores])

  const placements = useMemo(() => {
    const out = new Map<string, SeatId[]>()
    for (const s of seats.values()) if (s.personKey) out.set(s.personKey, [...(out.get(s.personKey) ?? []), s])
    return out
  }, [seats])

  const report = (r: LeaderResult) => {
    setError(r.ok ? null : r.error)
    if (!r.ok) {
      setSeats(seatMap(data.seats))
      setPeople(data.people)
    }
  }

  const place = (to: SeatId, key: string | null, from: SeatId | null) => {
    setSeats((cur) => {
      const next = new Map(cur)
      const target = cur.get(seatId(to))
      const was = target?.personKey ?? null
      next.set(seatId(to), { ...to, note: target?.note ?? "", personKey: key })
      if (from && seatId(from) !== seatId(to)) {
        const f = cur.get(seatId(from))
        next.set(seatId(from), { ...from, note: f?.note ?? "", personKey: was && was !== key ? was : null })
      }
      return next
    })
    setPicked(null)
    void placeLeader({ ...to, personKey: key, from }).then(report)
  }

  // Dragging: a pointer pressed on a face, moved more than a few pixels.
  // Without the move it is a tap, which picks that person for the next seat
  // tapped. Works the same with a finger, a pen or a mouse.
  const startDrag = (e: ReactPointerEvent, key: string, from: SeatId | null) => {
    if (e.button !== 0) return
    // Stops the browser starting a text selection or its own drag.
    e.preventDefault()
    setDrag({ key, from, sx: e.clientX, sy: e.clientY, x: e.clientX, y: e.clientY, live: false })
  }
  const seatAt = (x: number, y: number): string | null => {
    const el = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-seat]")
    return el?.dataset.seat ?? null
  }
  const onMove = useEffectEvent((e: PointerEvent) => {
    if (!drag) return
    at.current = { x: e.clientX, y: e.clientY }
    const live = drag.live || Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) > 6
    setDrag({ ...drag, x: e.clientX, y: e.clientY, live })
    if (live) setHover(seatAt(e.clientX, e.clientY))
  })
  const onUp = useEffectEvent((e: PointerEvent) => {
    const d = drag
    setDrag(null)
    setHover(null)
    if (!d) return
    if (!d.live) {
      setPicked((p) => (p === d.key ? null : d.key))
      return
    }
    const target = parseSeat(seatAt(e.clientX, e.clientY) ?? "")
    if (target) place(target, d.key, d.from)
    else if (d.from) place(d.from, null, null)
  })
  const dragging = drag !== null
  const live = drag?.live ?? false
  const at = useRef({ x: 0, y: 0 })
  // A seat can be off screen (on a phone the stores sit under the list), so
  // holding a face near the top or bottom edge scrolls the page.
  const edgeScroll = useEffectEvent(() => {
    const { x, y } = at.current
    const top = 90
    const bottom = window.innerHeight - 140
    const dy = y < top ? -(top - y) / 3 : y > bottom ? (y - bottom) / 3 : 0
    if (!dy) return
    window.scrollBy(0, Math.max(-28, Math.min(28, dy)))
    setHover(seatAt(x, y))
  })
  useEffect(() => {
    if (!live) return
    let frame = requestAnimationFrame(function step() {
      edgeScroll()
      frame = requestAnimationFrame(step)
    })
    return () => cancelAnimationFrame(frame)
  }, [live])
  useEffect(() => {
    if (!dragging) return
    const move = (e: PointerEvent) => onMove(e)
    const up = (e: PointerEvent) => onUp(e)
    window.addEventListener("pointermove", move)
    window.addEventListener("pointerup", up)
    window.addEventListener("pointercancel", up)
    return () => {
      window.removeEventListener("pointermove", move)
      window.removeEventListener("pointerup", up)
      window.removeEventListener("pointercancel", up)
    }
  }, [dragging])

  // The plain answer: which leader seats are still open, store by store.
  const gaps = data.stores.flatMap((st) => {
    const open = LEADER_ROLES.filter((r) => r.key !== "lead" && !seats.get(seatId({ storeId: st.id, role: r.key, slot: 0 }))?.personKey).map((r) => lower(r.label))
    return open.length ? [`${st.name} needs ${listWords(open)}`] : []
  })

  const needle = q.trim().toLowerCase()
  const filters: [string, string][] = [["all", "Everyone"], ["own", "Owners"], ...data.stores.map((s): [string, string] => [s.id, s.name]), ["free", "Not placed"]]
  let shown = people.filter(
    (p) =>
      (!needle || p.name.toLowerCase().includes(needle)) &&
      (filter === "all" || (filter === "own" && p.isOwner) || (filter === "free" && !placements.has(p.key)) || p.storeIds.includes(filter)),
  )
  if (sort === "score") shown = [...shown].sort((a, b) => (averageScore(b.scores) ?? -1) - (averageScore(a.scores) ?? -1))

  const pickedPerson = picked ? byKey.get(picked) : undefined
  const dragPerson = drag?.live ? byKey.get(drag.key) : undefined

  const roleWords = (s: SeatId) => `${lower(LEADER_ROLES.find((r) => r.key === s.role)?.label ?? "")} at ${storeById.get(s.storeId)?.name ?? ""}`

  return (
    <div className="ld" data-dragging={drag?.live || undefined}>
      <div className="ld__head">
        <Answer>
          {gaps.length ? `${gaps.join(". ")}.` : "Every store has a general manager, an assistant GM, a morning leader and a night leader."}
        </Answer>
        {error && (
          <p className="ld__error" role="alert">
            {error}
          </p>
        )}
      </div>
      <div className="ld__grid">
        <aside className="ld__people" aria-label="People">
          <div className="ld__peoplehead">
            <h3>
              People <span className="ld__mono">{shown.length === people.length ? people.length : `${shown.length} of ${people.length}`}</span>
            </h3>
            <Button variant="primary" onClick={() => setDialog({ kind: "add" })}>
              Add someone
            </Button>
          </div>
          <input className="ld__search" type="search" aria-label="Find someone" placeholder="Find someone" value={q} onChange={(e) => setQ(e.target.value)} />
          <div className="ld__pills" role="group" aria-label="Show">
            {filters.map(([k, label]) => (
              <button key={k} type="button" className="ld__pill" aria-pressed={filter === k} onClick={() => setFilter(k)}>
                {label}
              </button>
            ))}
          </div>
          <div className="ld__pills" role="group" aria-label="Sort">
            <span className="ld__mono">Sort</span>
            <button type="button" className="ld__pill" aria-pressed={sort === "az"} onClick={() => setSort("az")}>
              A to Z
            </button>
            <button type="button" className="ld__pill" aria-pressed={sort === "score"} onClick={() => setSort("score")}>
              Top score
            </button>
          </div>
          <p className="ld__hint">
            {pickedPerson
              ? `${pickedPerson.name} picked. Tap a seat to place them, or tap their face again to cancel.`
              : "Drag a face onto a seat, or tap a face and then a seat. Tap a name to score them."}
          </p>
          <ul className="ld__list">
            {shown.map((p) => {
              const at = placements.get(p.key) ?? []
              return (
                <li key={p.key} className="ld__person" data-picked={picked === p.key || undefined}>
                  <Face person={p} stores={storeById} onPointerDown={(e) => startDrag(e, p.key, null)} />
                  <button type="button" className="ld__who" onClick={() => setDialog({ kind: "person", key: p.key })}>
                    <span className="ld__name">{p.name}</span>
                    <span className={at.length ? "ld__sub ld__sub--on" : "ld__sub"}>{at.length ? at.map((s) => roleWords(s)).join(", ") : personLine(p, storeById)}</span>
                  </button>
                  <ScoreChip scores={p.scores} />
                </li>
              )
            })}
            {shown.length === 0 && <li className="ld__hint">Nobody matches. Add them with Add someone.</li>}
          </ul>
        </aside>

        <div className="ld__stores">
          {data.stores.map((st) => {
            const filled = seatKeys().filter((k) => seats.get(seatId({ storeId: st.id, ...k }))?.personKey).length
            return (
              <section key={st.id} className="ld__store" aria-label={st.name} style={{ ["--ld-store" as string]: st.color }}>
                <header className="ld__storehead">
                  <span className="ld__dot" aria-hidden="true" />
                  <h3>{st.name}</h3>
                  <span className="ld__mono">
                    {filled} of {seatKeys().length}
                  </span>
                </header>
                <ol className="ld__seats">
                  {seatKeys().map((k) => {
                    const id: SeatId = { storeId: st.id, ...k }
                    const row = seats.get(seatId(id))
                    const p = row?.personKey ? byKey.get(row.personKey) : undefined
                    const role = LEADER_ROLES.find((r) => r.key === k.role)!
                    const also = p ? (placements.get(p.key) ?? []).filter((s) => seatId(s) !== seatId(id)) : []
                    return (
                      <li
                        key={seatId(id)}
                        className="ld__seat"
                        data-seat={seatId(id)}
                        data-full={p ? true : undefined}
                        data-hot={hover === seatId(id) ? true : undefined}
                        data-ready={!p && (picked || drag?.live) ? true : undefined}
                      >
                        <span className="ld__role">{role.label}</span>
                        <button type="button" className="ld__notebtn" aria-label={`${row?.note ? "Edit note" : "Add a note"} on ${role.label} at ${st.name}`} onClick={() => setDialog({ kind: "note", seat: id })}>
                          {row?.note ? "Edit note" : "Note"}
                        </button>
                        {p ? (
                          <>
                            <Face person={p} stores={storeById} small onPointerDown={(e) => startDrag(e, p.key, id)} />
                            <button type="button" className="ld__who" onClick={() => setDialog({ kind: "person", key: p.key })}>
                              <span className="ld__name">{p.name}</span>
                              <span className={also.length ? "ld__sub ld__sub--warn" : "ld__sub"}>
                                {also.length
                                  ? `Also ${also.map((s) => roleWords(s)).join(", ")}`
                                  : !p.isOwner && !p.storeIds.includes(st.id) && p.storeIds.length
                                    ? `Usually at ${p.storeIds.map((s) => storeById.get(s)?.name).join(", ")}`
                                    : p.isOwner
                                      ? "Owner"
                                      : (p.job ?? "")}
                              </span>
                            </button>
                            <ScoreChip scores={p.scores} />
                            <button type="button" className="ld__x" aria-label={`Take ${p.name} off ${role.label}`} onClick={() => place(id, null, null)}>
                              ×
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            className="ld__open"
                            onClick={() => (picked ? place(id, picked, null) : setDialog({ kind: "pick", seat: id }))}
                          >
                            {pickedPerson ? `Put ${pickedPerson.name.split(" ")[0]} here` : "Open · tap or drag someone here"}
                          </button>
                        )}
                        {row?.note && <p className="ld__note">{row.note}</p>}
                      </li>
                    )
                  })}
                </ol>
              </section>
            )
          })}
        </div>
      </div>

      {dragPerson &&
        drag &&
        createPortal(
          <div className="ld__ghost" style={{ left: drag.x + 10, top: drag.y + 10 }} aria-hidden="true">
            <Face person={dragPerson} stores={storeById} small />
            {dragPerson.name}
          </div>,
          document.body,
        )}

      {dialog?.kind === "person" && byKey.get(dialog.key) && (
        <PersonDialog
          key={dialog.key}
          person={byKey.get(dialog.key)!}
          stores={storeById}
          seatsHeld={(placements.get(dialog.key) ?? []).map(roleWords)}
          onClose={() => setDialog(null)}
          onPlace={() => {
            setPicked(dialog.key)
            setDialog(null)
          }}
          onSaved={(p) => setPeople((cur) => cur.map((x) => (x.key === p.key ? p : x)))}
          onRemoved={(key) => {
            setPeople((cur) => cur.filter((x) => x.key !== key))
            setSeats((cur) => new Map([...cur].map(([k, s]) => [k, s.personKey === key ? { ...s, personKey: null } : s])))
          }}
        />
      )}
      {dialog?.kind === "add" && (
        <AddDialog
          stores={data.stores}
          taken={new Set(people.map((p) => p.key))}
          onClose={() => setDialog(null)}
          onAdded={(p) => {
            setPeople((cur) => [...cur, p])
            setDialog({ kind: "person", key: p.key })
          }}
        />
      )}
      {dialog?.kind === "pick" && (
        <PickDialog
          title={`${LEADER_ROLES.find((r) => r.key === dialog.seat.role)?.label} at ${storeById.get(dialog.seat.storeId)?.name}`}
          people={people}
          storeId={dialog.seat.storeId}
          stores={storeById}
          placements={placements}
          roleWords={roleWords}
          onClose={() => setDialog(null)}
          onPick={(key) => {
            place(dialog.seat, key, null)
            setDialog(null)
          }}
        />
      )}
      {dialog?.kind === "note" && (
        <NoteDialog
          title={`${LEADER_ROLES.find((r) => r.key === dialog.seat.role)?.label} at ${storeById.get(dialog.seat.storeId)?.name}`}
          note={seats.get(seatId(dialog.seat))?.note ?? ""}
          onClose={() => setDialog(null)}
          onSave={async (note) => {
            const r = await setSeatNote({ ...dialog.seat, note })
            if (r.ok)
              setSeats((cur) => {
                const next = new Map(cur)
                const s = cur.get(seatId(dialog.seat))
                next.set(seatId(dialog.seat), { ...dialog.seat, personKey: s?.personKey ?? null, note: note.trim() })
                return next
              })
            return r
          }}
        />
      )}
    </div>
  )
}

function personLine(p: BoardPerson, stores: Map<string, LeaderStore>): string {
  const where = p.isOwner ? "Owner" : p.storeIds.map((id) => stores.get(id)?.name).filter(Boolean).join(", ")
  return [where, p.isOwner ? null : p.job, p.addedByHand ? "added here" : null].filter(Boolean).join(" · ")
}

function Face({
  person,
  stores,
  small,
  onPointerDown,
}: {
  person: BoardPerson
  stores: Map<string, LeaderStore>
  small?: boolean
  onPointerDown?: (e: ReactPointerEvent) => void
}) {
  const color = person.isOwner ? "var(--ct-ink)" : (stores.get(person.storeIds[0] ?? "")?.color ?? "var(--ct-ink-3)")
  return (
    <span
      className={small ? "ld__face ld__face--sm" : "ld__face"}
      style={{ ["--ld-face" as string]: color }}
      onPointerDown={onPointerDown}
      title={onPointerDown ? `Drag ${person.name} to a seat` : undefined}
      aria-hidden="true"
    >
      {person.initials}
    </span>
  )
}

function ScoreChip({ scores, big }: { scores: Scores; big?: boolean }) {
  const avg = averageScore(scores)
  return (
    <span className={big ? "ld__score ld__score--big" : "ld__score"} data-tone={scoreTone(avg)} title={avg == null ? "Not scored yet" : `Average of ${Object.keys(scores).length} scores`}>
      {avg == null ? (big ? "Not scored" : "–") : avg.toFixed(1)}
    </span>
  )
}

function PersonDialog({
  person,
  stores,
  seatsHeld,
  onClose,
  onPlace,
  onSaved,
  onRemoved,
}: {
  person: BoardPerson
  stores: Map<string, LeaderStore>
  seatsHeld: string[]
  onClose: () => void
  onPlace: () => void
  onSaved: (p: BoardPerson) => void
  onRemoved: (key: string) => void
}) {
  const [scores, setScores] = useState<Scores>(person.scores)
  const [note, setNote] = useState(person.note)
  const [isOwner, setIsOwner] = useState(person.isOwner)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const changed = JSON.stringify(scores) !== JSON.stringify(person.scores) || note.trim() !== person.note || isOwner !== person.isOwner

  const save = async () => {
    setBusy(true)
    const r = await savePerson({ key: person.key, name: person.name, scores: scores as Record<string, number>, note, isOwner })
    setBusy(false)
    if (!r.ok) return setError(r.error)
    onSaved({ ...person, scores, note: note.trim(), isOwner })
    onClose()
  }
  const remove = async () => {
    setBusy(true)
    const r = await removeLeaderPerson({ key: person.key })
    setBusy(false)
    if (!r.ok) return setError(r.error)
    onRemoved(person.key)
    onClose()
  }

  return (
    <ModalDialog className="ld-scrim" onClose={onClose} aria-labelledby="ld-person-title">
      <div className="ld-dialog ld-dialog--wide">
        <div className="ld-dialog__top">
          <Face person={{ ...person, isOwner }} stores={stores} />
          <div className="ld-dialog__who">
            <h2 id="ld-person-title">{person.name}</h2>
            <p>{personLine({ ...person, isOwner }, stores)}</p>
          </div>
          <ScoreChip scores={scores} big />
        </div>
        <p className="ld-dialog__line">{seatsHeld.length ? `On the board as ${seatsHeld.join(", ")}.` : "Not on the board yet."}</p>
        <div className="cu-btnrow">
          <div className="cu-btnrow__in">
            <Button onClick={onPlace}>Place on the board</Button>
            <label className="ld-check">
              <input type="checkbox" checked={isOwner} onChange={(e) => setIsOwner(e.target.checked)} /> Owner
            </label>
          </div>
        </div>
        <h3 className="ld-dialog__h">Score, 1 to 5</h3>
        <ul className="ld-crit">
          {LEADER_CRITERIA.map((c) => {
            const v = scores[c.key]
            return (
              <li key={c.key}>
                <div className="ld-crit__label">
                  <b>{c.label}</b>
                  <span>{v ? SCORE_WORDS[v] : "Not scored"}</span>
                </div>
                <p>{c.help}</p>
                <div className="ld-crit__btns" role="group" aria-label={c.label}>
                  {[1, 2, 3, 4, 5].map((n) => (
                    <button
                      key={n}
                      type="button"
                      aria-pressed={v === n}
                      aria-label={`${c.label}: ${n}, ${SCORE_WORDS[n]}`}
                      data-tone={n >= 4 ? "good" : n === 3 ? "warn" : "bad"}
                      onClick={() =>
                        setScores((cur) => {
                          const next = { ...cur }
                          if (next[c.key] === n) delete next[c.key]
                          else next[c.key] = n
                          return next
                        })
                      }
                    >
                      {n}
                    </button>
                  ))}
                </div>
              </li>
            )
          })}
        </ul>
        <label className="ld-field">
          Notes on {person.name.split(" ")[0]}
          <textarea value={note} maxLength={MAX_NOTE_CHARS} rows={3} onChange={(e) => setNote(e.target.value)} placeholder="Strong closer, wants more hours, training for night leader…" />
        </label>
        {error && (
          <p className="ld__error" role="alert">
            {error}
          </p>
        )}
        <div className="cu-btnrow">
          <div className="cu-btnrow__in">
            <Button variant="primary" onClick={save} disabled={!changed} state={busy ? "busy" : undefined}>
              Save
            </Button>
            <Button onClick={onClose}>Close</Button>
            {person.addedByHand && (
              <Button variant="quiet" onClick={remove} disabled={busy}>
                Remove from list
              </Button>
            )}
          </div>
        </div>
      </div>
    </ModalDialog>
  )
}

function AddDialog({
  stores,
  taken,
  onClose,
  onAdded,
}: {
  stores: LeaderStore[]
  taken: Set<string>
  onClose: () => void
  onAdded: (p: BoardPerson) => void
}) {
  const [name, setName] = useState("")
  const [storeIds, setStoreIds] = useState<string[]>([])
  const [job, setJob] = useState<string | null>(null)
  const [isOwner, setIsOwner] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    const clean = name.trim().replace(/\s+/g, " ")
    if (clean.split(" ").length < 2) return setError("Type a first and last name")
    if (!storeIds.length) return setError("Pick at least one store")
    if (taken.has(nameKey(clean))) return setError(`${clean} is already on the list`)
    setBusy(true)
    const r = await addLeaderPerson({ name: clean, storeIds, job, isOwner })
    setBusy(false)
    if (!r.ok) return setError(r.error)
    const w = clean.split(" ")
    onAdded({
      key: nameKey(clean),
      name: clean,
      initials: (w[0][0] + w[w.length - 1][0]).toUpperCase(),
      storeIds: stores.filter((s) => storeIds.includes(s.id)).map((s) => s.id),
      job,
      isOwner,
      addedByHand: true,
      scores: {},
      note: "",
    })
  }

  return (
    <ModalDialog className="ld-scrim" onClose={onClose} aria-labelledby="ld-add-title">
      <form className="ld-dialog" onSubmit={submit}>
        <h2 id="ld-add-title">Add someone</h2>
        <p>For someone who isn’t in Harri or the crew list yet. If Harri adds them later, the two meet on their name.</p>
        <label className="ld-field">
          First and last name
          <input value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" autoFocus />
        </label>
        <div className="ld-field">
          Works at
          <div className="ld__pills">
            {stores.map((s) => (
              <button
                key={s.id}
                type="button"
                className="ld__pill"
                aria-pressed={storeIds.includes(s.id)}
                onClick={() => setStoreIds((cur) => (cur.includes(s.id) ? cur.filter((x) => x !== s.id) : [...cur, s.id]))}
              >
                {s.name}
              </button>
            ))}
          </div>
        </div>
        <div className="ld-field">
          Usual job
          <div className="ld__pills">
            {JOBS.map((j) => (
              <button key={j} type="button" className="ld__pill" aria-pressed={job === j} onClick={() => setJob(job === j ? null : j)}>
                {j}
              </button>
            ))}
          </div>
        </div>
        <label className="ld-check">
          <input type="checkbox" checked={isOwner} onChange={(e) => setIsOwner(e.target.checked)} /> Owner
        </label>
        {error && (
          <p className="ld__error" role="alert">
            {error}
          </p>
        )}
        <div className="cu-btnrow">
          <div className="cu-btnrow__in">
            <Button type="submit" variant="primary" state={busy ? "busy" : undefined}>
              Add to the list
            </Button>
            <Button onClick={onClose}>Cancel</Button>
          </div>
        </div>
      </form>
    </ModalDialog>
  )
}

function PickDialog({
  title,
  people,
  storeId,
  stores,
  placements,
  roleWords,
  onClose,
  onPick,
}: {
  title: string
  people: BoardPerson[]
  storeId: string
  stores: Map<string, LeaderStore>
  placements: Map<string, SeatId[]>
  roleWords: (s: SeatId) => string
  onClose: () => void
  onPick: (key: string) => void
}) {
  const [q, setQ] = useState("")
  const needle = q.trim().toLowerCase()
  // This store's people first, then owners, then everyone else.
  const rank = (p: BoardPerson) => (p.storeIds.includes(storeId) && !p.isOwner ? 0 : p.isOwner ? 1 : 2)
  const list = people.filter((p) => !needle || p.name.toLowerCase().includes(needle)).sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name))
  return (
    <ModalDialog className="ld-scrim" onClose={onClose} aria-labelledby="ld-pick-title">
      <div className="ld-dialog ld-dialog--wide">
        <h2 id="ld-pick-title">{title}</h2>
        <input className="ld__search" type="search" aria-label="Find someone" placeholder="Find someone" value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
        <ul className="ld__list ld__list--pick">
          {list.map((p) => {
            const at = placements.get(p.key) ?? []
            return (
              <li key={p.key}>
                <button type="button" className="ld__person ld__person--btn" onClick={() => onPick(p.key)}>
                  <Face person={p} stores={stores} />
                  <span className="ld__who">
                    <span className="ld__name">{p.name}</span>
                    <span className={at.length ? "ld__sub ld__sub--on" : "ld__sub"}>{at.length ? at.map(roleWords).join(", ") : personLine(p, stores)}</span>
                  </span>
                  <ScoreChip scores={p.scores} />
                </button>
              </li>
            )
          })}
        </ul>
        <div className="cu-btnrow">
          <div className="cu-btnrow__in">
            <Button onClick={onClose}>Cancel</Button>
          </div>
        </div>
      </div>
    </ModalDialog>
  )
}

function NoteDialog({ title, note, onClose, onSave }: { title: string; note: string; onClose: () => void; onSave: (note: string) => Promise<LeaderResult> }) {
  const [text, setText] = useState(note)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    const r = await onSave(text)
    setBusy(false)
    if (!r.ok) return setError(r.error)
    onClose()
  }
  return (
    <ModalDialog className="ld-scrim" onClose={onClose} aria-labelledby="ld-note-title">
      <form className="ld-dialog" onSubmit={submit}>
        <h2 id="ld-note-title">Note on {title}</h2>
        <p>Everyone who opens Leaders sees it. It stays with the seat when the person changes.</p>
        <label className="ld-field">
          Note
          <textarea value={text} maxLength={MAX_NOTE_CHARS} rows={4} onChange={(e) => setText(e.target.value)} placeholder="Hiring for this. Covers Tue to Sat, 6 am to 2 pm…" autoFocus />
        </label>
        {error && (
          <p className="ld__error" role="alert">
            {error}
          </p>
        )}
        <div className="cu-btnrow">
          <div className="cu-btnrow__in">
            <Button type="submit" variant="primary" state={busy ? "busy" : undefined}>
              Save note
            </Button>
            <Button onClick={onClose}>Cancel</Button>
          </div>
        </div>
      </form>
    </ModalDialog>
  )
}
