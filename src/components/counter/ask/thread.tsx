"use client"

import { memo, useEffect, useRef, useState } from "react"
import { useReducedMotion } from "@/components/counter/motion/use-reduced-motion"
import { ThreadAnswer, ThreadChevron, type ThreadAnswerProps } from "@/components/counter/ask/thread-answer"
import type { AskFeedback } from "@/lib/counter/ask-feedback"
import type { AskTurn } from "@/lib/counter/adapters/ask"
import {
  askAnswer,
  askFailure,
  askPending,
  askStopped,
  restoredAskState,
  type AskState,
  type AskTurnView,
} from "@/lib/counter/ask-state"

/**
 * THE THREAD — mock-ups C4A3 (an answer) and C4A4 (a follow-up).
 *
 * The owner's question is a small right-aligned line; the answer under it
 * fills the column (`ThreadAnswer`). Every answer but the newest folds to a
 * one-line row — its number and its title — which reopens on a tap, so a
 * five-question thread is five rows and one answer, not five screens.
 *
 * Questions sent while an answer is still streaming are drawn at once, as
 * waiting lines under the thread; the page sends them in order as each answer
 * settles ("You can keep typing. It answers in order.").
 */

export interface ThreadTurn {
  id: string
  question: string
  state: AskState
}

/**
 * A stored thread's turns, paired question-with-answer, as the live turns
 * are shaped — so a restored thread and a live one go through one renderer.
 */
export function turnsFromStored(turns: readonly AskTurn[]): ThreadTurn[] {
  const out: ThreadTurn[] = []
  let question: string | null = null
  for (const t of turns) {
    if (t.role === "user") {
      if (question !== null) out.push(unanswered(`q-${out.length}`, question))
      question = t.text
      continue
    }
    const q = question ?? t.question ?? ""
    question = null
    out.push({ id: t.id, question: q, state: restoredAskState({ ...t, question: q }) })
  }
  if (question !== null) out.push(unanswered(`q-${out.length}`, question))
  return out
}

function unanswered(id: string, question: string): ThreadTurn {
  return { id, question, state: { status: "failed", question, message: "This question was never answered." } }
}

/**
 * The live turns, with every turn that has SETTLED kept as the very object it
 * settled as.
 *
 * `useAsk` rebuilds every turn's state on every streamed token, so a finished
 * answer two questions back arrives as a new (identical) object each time and
 * would defeat `memo`. Only the newest turn can still change, so an older turn
 * that has an entry here is served from it.
 */
export function useSettledTurns(turns: readonly AskTurnView[]): readonly AskTurnView[] {
  const [seen, setSeen] = useState(turns)
  const [out, setOut] = useState(turns)
  if (seen !== turns) {
    setSeen(turns)
    const prev = new Map(out.map((t) => [t.id, t]))
    setOut(
      turns.map((t, i) => {
        const hit = prev.get(t.id)
        const last = i === turns.length - 1
        return !last && hit && hit.question === t.question && !askPending(hit.state) ? hit : t
      }),
    )
  }
  return out
}

/** The one line a folded answer keeps: its number and its title. */
export function foldSummary(t: ThreadTurn): { value: string | null; title: string; tone: string } {
  const answer = askAnswer(t.state)
  const fig = answer && answer.form !== "empty" ? (answer.filed?.figures[0] ?? null) : null
  const title = fig?.label ?? answer?.filed?.verdict ?? t.question
  const tone = fig?.direction === "down" ? "is-bad" : fig?.direction === "up" ? "is-good" : ""
  if (askStopped(t.state)) return { value: null, title: `${t.question} · stopped`, tone: "" }
  if (askFailure(t.state)) return { value: null, title: t.question, tone: "" }
  return { value: fig?.value ?? null, title, tone }
}

export function AskThread({
  turns,
  waiting = [],
  foldAll = false,
  liveSince,
  onAsk,
  onFresh,
  onRate,
  onFork,
  onContinue,
  scopeNow,
  inline = false,
}: {
  turns: readonly ThreadTurn[]
  /** Questions typed while an answer streamed, not yet sent. */
  waiting?: readonly string[]
  /** Fold every turn, the newest too — a stored thread with live turns under it. */
  foldAll?: boolean
  /** When the question in flight was sent (epoch ms); null when nothing is. */
  liveSince: number | null
  onAsk: (q: string) => void
  onFresh?: (q: string) => void
  onRate?: (chatTurnId: string | null, f: AskFeedback | null) => Promise<string | null>
  onFork?: (messageId: string) => void
  /** A stopped turn's "Continue" — the same question again. */
  onContinue: (q: string) => void
  scopeNow?: ThreadAnswerProps["scopeNow"]
  /** Sits inside another page: no room held under the answer, and it never scrolls that page. */
  inline?: boolean
}) {
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set())
  const reduced = useReducedMotion()
  const newest = useRef<HTMLDivElement>(null)
  const count = turns.length + waiting.length
  const lastTurn = turns.at(-1)
  const pendingTail = waiting.length > 0 || (lastTurn ? askPending(lastTurn.state) : false)
  /*
   * The room under the answer stays once a question has been asked here. It
   * used to go the moment the answer settled, and a short answer then pulled
   * the page up under the reader. The next question needs the same room, so
   * keeping it until then moves nothing. (Decided during render: the tail is
   * part of the same commit as the turn that first needs it.)
   */
  const [keepTail, setKeepTail] = useState(false)
  if (pendingTail && !keepTail) setKeepTail(true)

  // A NEW QUESTION scrolls its own line to the top of the view, once — the
  // answer then grows downward under it without moving it.
  useEffect(() => {
    if (count === 0 || inline) return
    newest.current?.scrollIntoView?.({ behavior: reduced ? "auto" : "smooth", block: "start" })
  }, [count, reduced, inline])

  const toggle = (id: string) =>
    setOpen((s) => {
      const next = new Set(s)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })

  return (
    <div className="ath-thread">
      {turns.map((t, i) => {
        const last = i === turns.length - 1
        const foldable = !last || foldAll
        const folded = foldable && !open.has(t.id)
        return (
          <div className="ath-turn" key={t.id} ref={last && waiting.length === 0 ? newest : undefined}>
            {foldable ? <FoldRow turn={t} open={!folded} onToggle={toggle} /> : null}
            {folded ? null : (
              <TurnBody
                turn={t}
                liveSince={last ? liveSince : null}
                onAsk={onAsk}
                onFresh={onFresh}
                onRate={onRate}
                onFork={onFork}
                onContinue={onContinue}
                scopeNow={last ? scopeNow : null}
                announce={last && !foldAll}
                showQuestion
              />
            )}
          </div>
        )
      })}
      {waiting.map((q, i) => (
        <div className="ath-turn is-waiting" key={`w-${i}-${q}`} ref={i === waiting.length - 1 ? newest : undefined}>
          <p className="ath-q">{q}</p>
          <p className="ath-wait">Next in line</p>
        </div>
      ))}
      {/* While an answer is on its way, room under it so the question's line
          can sit at the top of the view and the answer grows into the space
          rather than pushing the page — and it stays after the answer
          settles (see `keepTail`). */}
      {!inline && (pendingTail || keepTail) ? <div className="ath-tail" aria-hidden="true" /> : null}
    </div>
  )
}

const FoldRow = memo(function FoldRow({
  turn,
  open,
  onToggle,
}: {
  turn: ThreadTurn
  open: boolean
  onToggle: (id: string) => void
}) {
  const s = foldSummary(turn)
  return (
    <button
      type="button"
      className={`ath-fold${open ? " is-open" : ""}`}
      aria-expanded={open}
      onClick={() => onToggle(turn.id)}
    >
      {s.value ? <span className={`ath-fold__v ${s.tone}`}>{s.value}</span> : null}
      <span className="ath-fold__t">{s.title}</span>
      <ThreadChevron />
    </button>
  )
})

const TurnBody = memo(function TurnBody({
  turn,
  liveSince,
  onAsk,
  onFresh,
  onRate,
  onFork,
  onContinue,
  scopeNow,
  announce,
  showQuestion,
}: {
  turn: ThreadTurn
  /** When the question in flight was sent (epoch ms); null when nothing is. */
  liveSince: number | null
  onAsk: (q: string) => void
  onFresh?: (q: string) => void
  onRate?: ThreadAnswerProps["onRate"]
  onFork?: (messageId: string) => void
  onContinue: (q: string) => void
  scopeNow?: ThreadAnswerProps["scopeNow"]
  /** The newest turn only: announced to screen readers. */
  announce: boolean
  showQuestion: boolean
}) {
  const stopped = askStopped(turn.state)
  return (
    <>
      {showQuestion ? <p className="ath-q">{turn.question}</p> : null}
      {stopped ? (
        <div className="ath-ans">
          <p className="ath-say">
            {stopped.durationMs > 0 ? `Stopped after ${(stopped.durationMs / 1000).toFixed(1)} s.` : "You stopped this one."} The question
            is kept.
          </p>
          <div className="ath-chips">
            <button type="button" className="ath-chip is-primary" onClick={() => onContinue(turn.question)}>
              Continue
            </button>
          </div>
        </div>
      ) : (
        <ThreadAnswer
          state={turn.state}
          onAsk={onAsk}
          onFresh={onFresh}
          onRate={onRate}
          onFork={onFork}
          liveSince={liveSince}
          scopeNow={scopeNow}
          announce={announce}
        />
      )}
    </>
  )
})

/** A stored thread's place while it loads: a question line and an answer's first lines. */
export function ThreadHold() {
  return (
    <div className="ath-hold" aria-hidden="true">
      <i className="q" />
      <i className="n" />
      <i />
      <i />
    </div>
  )
}
