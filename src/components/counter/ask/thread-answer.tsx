"use client"

import { memo, useEffect, useState } from "react"
import { CneMark } from "@/components/counter/brand/cne-mark"
import { labelFor } from "@/components/chat/tool-labels"
import { AskShow } from "@/components/counter/ask/ask-show"
import { AnswerText, OpenRecords, SourceChips } from "@/components/counter/ask/answer-text"
import { CacheTag, HowIGotHereList } from "@/components/counter/ask/read-row"
import { TurnFoot } from "@/components/counter/ask/turn-foot"
import type { AskFeedback } from "@/lib/counter/ask-feedback"
import { failureClause } from "@/lib/counter/ask-meta"
import { uncheckedLine } from "@/lib/chat/verify-numbers"
import { linker, recordsToOpen } from "@/lib/chat/link-words"
import type { ReturnFigure } from "@/lib/chat/return"
import {
  askAnswer,
  askDraft,
  askFailure,
  askPending,
  askQuestion,
  askReading,
  askStreamingText,
  type AskAnswer,
  type AskState,
  type AskStep,
} from "@/lib/counter/ask-state"

/**
 * ONE ANSWER, as the approved "A · Thread" design draws it (owner,
 * 2026-12-20; mock-ups C4A3/C4A4 in the design canvas).
 *
 * The answer is not a bubble. It fills the column, in this order:
 *
 * ```
 * .ath-ans
 *   .ath-hero       the FIRST filed figure, big — the one number to read
 *   p.ath-say       the verdict, one plain sentence
 *   AskShow         the picture, when a tool drew one (chart or table)
 *   .ath-rows       the OTHER filed figures, one row each, tap to ask why
 *   p.ath-note      the model's own paragraph, quiet
 *   .ath-was        "Answered for …" when the page's scope has moved since
 *   .cachetag       "From the 06:12 run" for a replayed answer
 *   .ath-checked    "Numbers checked" + one chip per source it read
 *                   — or "Not checked: …" when the answer check found an
 *                   amount no lookup returned (verify-numbers.ts)
 *   .ath-chips      the model's follow-ups
 *   details.ath-more  ONE quiet "Sources and steps" disclosure, closed:
 *                   rate · fork · copy · cost (TurnFoot) and the calls made
 * ```
 *
 * Everything that needs the finished turn sits BELOW the paragraph, so a
 * turn settling only ever adds to the bottom — nothing is inserted above the
 * number the owner is already reading. The approved mock has no footer rows
 * under an answer; the rating, copy and provenance stay one tap away in the
 * closed disclosure rather than as two always-on rows.
 *
 * Every piece comes from the selectors the old renderer used —
 * `selectFiledReturn` (verdict, figures, follow-ups), `selectPresentations`
 * (the picture), `checkAnswerNumbers` (the check) — so nothing about WHAT an
 * answer is changed; only how it is laid out. No example numbers live here:
 * a turn with no figures simply has no hero and leads with its sentence.
 *
 * ## Why this is memoised and takes only primitives and stable callbacks
 *
 * The page re-renders once per streamed token (the engine publishes a new
 * snapshot each time). A finished answer must not re-render with it, so the
 * thread hands each settled turn the SAME state object every time
 * (`useSettledTurns` in thread.tsx) and every prop here is either that object,
 * a primitive, or a callback the page keeps stable. `memo` then skips the
 * whole subtree. The one turn still streaming re-renders, which is the point.
 */

export interface ThreadAnswerProps {
  state: AskState
  /** Ask a follow-up in this thread — chips, rows and "Ask again" all use it. */
  onAsk: (question: string) => void
  /** The same question again, past the cache. */
  onFresh?: (question: string) => void
  /** Rate the turn; `chatTurnId` is null when the turn's id never arrived. */
  onRate?: (chatTurnId: string | null, feedback: AskFeedback | null) => Promise<string | null>
  /** Fork from this answer — only a turn that has a stored message id. */
  onFork?: (messageId: string) => void
  /** When the live turn was sent (epoch ms); the thinking line counts from it. */
  liveSince?: number | null
  /**
   * The scope the page is set to now. When it differs from the scope the
   * answer was computed under, a row says so and offers to ask again.
   */
  scopeNow?: { store: string; range: string | null } | null
  /**
   * Announce changes to screen readers (a polite live region). Only the
   * newest turn should: reopening a folded old answer must not be read out.
   */
  announce?: boolean
}

export const ThreadAnswer = memo(function ThreadAnswer({
  state,
  onAsk,
  onFresh,
  onRate,
  onFork,
  liveSince = null,
  scopeNow = null,
  announce = true,
}: ThreadAnswerProps) {
  const live = announce ? ("polite" as const) : undefined
  if (askPending(state)) {
    // The filed return has landed: draw the answer in the layout it will
    // keep, and let the paragraph grow under it. Before that, the steps.
    const draft = askDraft(state)
    if (draft) return <AnswerLayout answer={draft} live onAsk={onAsk} ariaLive={live} />
    return <ThreadThinking steps={askReading(state)} liveSince={liveSince} partial={streamingText(state)} announce={announce} />
  }

  const answer = askAnswer(state)
  const failure = askFailure(state)

  if (!answer) {
    return (
      <div className="ath-ans" aria-live={live}>
        <p className="ath-say">{failure ?? "No answer came back."}</p>
        {onFresh ? (
          <div className="ath-chips">
            <button type="button" className="ath-chip is-primary" onClick={() => onFresh(askQuestion(state))}>
              Ask again
            </button>
          </div>
        ) : null}
      </div>
    )
  }

  return (
    <AnswerLayout
      answer={answer}
      live={false}
      onAsk={onAsk}
      onFresh={onFresh}
      onRate={onRate}
      onFork={onFork}
      scopeNow={scopeNow}
      ariaLive={live}
    />
  )
})

/**
 * The answer's layout, for a settled turn and for one still streaming.
 *
 * ONE renderer for both is what keeps the answer still when the turn
 * settles: the hero, the verdict, the picture, the figure rows and the
 * paragraph are drawn by the same lines in the same order either way. `live`
 * only holds back what needs the finished turn — the stale-scope row, the
 * cache tag, the failed-source notes, the number check, the follow-ups and
 * the "Sources and steps" disclosure — all of which sit BELOW the paragraph,
 * so settling adds to the bottom of the column and moves nothing above it.
 */
function AnswerLayout({
  answer,
  live,
  onAsk,
  onFresh,
  onRate,
  onFork,
  scopeNow = null,
  ariaLive,
}: {
  answer: AskAnswer
  live: boolean
  ariaLive?: "polite"
  onAsk: ThreadAnswerProps["onAsk"]
  onFresh?: ThreadAnswerProps["onFresh"]
  onRate?: ThreadAnswerProps["onRate"]
  onFork?: ThreadAnswerProps["onFork"]
  scopeNow?: ThreadAnswerProps["scopeNow"]
}) {
  const filed = answer.filed
  const empty = answer.form === "empty"
  const figures = empty ? [] : (filed?.figures ?? [])
  const hero = figures[0] ?? null
  const rows = figures.slice(1)
  const verdict = filed?.verdict ?? ""
  // A refusal's paragraph IS the answer, so it is the sentence. An unfiled
  // answer leads with its paragraph for the same reason.
  const sentence = verdict && !empty ? verdict : answer.body
  const note = verdict && !empty ? answer.body : ""
  const unchecked = empty ? null : uncheckedLine(answer.unchecked ?? [])
  const sources = sourcesOf(answer)
  const links = answer.links ?? []
  const link = linker(links)
  const inTable = new Set(answer.shown.flatMap(({ present }) => (present.kind === "table" ? present.rows.flatMap((r) => r.href ?? []) : [])))
  const open = live || empty ? [] : recordsToOpen([sentence, ...figures.flatMap((f) => [f.label, f.value]), note].join("\n"), links, inTable)

  const was = answer.scope
  const moved =
    was && scopeNow ? was.store !== scopeNow.store || (scopeNow.range !== null && was.range !== scopeNow.range) : false

  const copyText = [
    verdict,
    ...figures.map((f) => `${f.label}: ${f.value}${f.delta ? ` (${f.delta})` : ""}`),
    answer.body,
  ]
    .filter(Boolean)
    .join("\n")

  return (
    <div
      className={`ath-ans${answer.meta?.cached ? " is-cached" : ""}${live ? " is-live" : ""}`}
      aria-live={ariaLive}
      aria-busy={live || undefined}
    >
      {hero ? (
        <div className="ath-hero">
          <span className="ath-hero__v">{hero.value}</span>
          {hero.delta ? <span className={`ath-hero__d ${toneOf(hero)}`}>{hero.delta}</span> : null}
        </div>
      ) : null}
      {sentence ? (
        <p className={`ath-say${hero ? "" : " is-lead"}${empty ? " is-refusal" : ""}`}>
          <AnswerText text={sentence} link={link} />
        </p>
      ) : null}

      {answer.shown.length > 0 ? (
        <div className="ath-pic">
          <AskShow shown={answer.shown} />
        </div>
      ) : null}

      {rows.length > 0 ? (
        <div className="ath-rows">
          {rows.map((f) => (
            <button
              type="button"
              key={`${f.label}:${f.value}`}
              className="ath-row"
              onClick={() => onAsk(`What's behind ${lowerFirst(f.label)}?`)}
            >
              <span className={`ath-row__v ${toneOf(f)}`}>{f.value}</span>
              <span className="ath-row__t">
                {f.label}
                {f.delta ? <span className="ath-row__s">{f.delta}</span> : null}
              </span>
              <Chevron />
            </button>
          ))}
        </div>
      ) : null}

      {note ? (
        <p className="ath-note">
          <AnswerText text={note} link={link} />
        </p>
      ) : null}

      <OpenRecords records={open} />

      {/* Below the paragraph, never above the number: these arrive when the
          turn settles, and nothing may be inserted above what is already
          being read. */}
      {!live && moved && was && scopeNow ? (
        <div className="ath-was">
          <span>
            Answered for {was.store} · {was.range}
          </span>
          <button type="button" onClick={() => onAsk(answer.question)}>
            Ask again for {scopeNow.store === was.store ? scopeNow.range : `${scopeNow.store} · ${scopeNow.range}`}
          </button>
        </div>
      ) : null}
      {live ? null : (
        <CacheTag meta={answer.meta} onFresh={onFresh ? () => onFresh(answer.question) : undefined} />
      )}

      {live ? null : answer.meta && answer.meta.failed.length > 0 ? (
        <div className="ath-out">
          {answer.meta.failed.map((t) => (
            <p key={t}>
              <b>{labelFor(t).short}</b> {failureClause(answer.meta?.failedReasons[t])}
            </p>
          ))}
          {onFresh ? (
            <button type="button" className="ath-chip is-primary" onClick={() => onFresh(answer.question)}>
              Try again
            </button>
          ) : null}
        </div>
      ) : null}

      {!live && answer.cut ? (
        <div className="ath-was">
          <span>This answer was cut short.</span>
          {onFresh ? (
            <button type="button" onClick={() => onFresh(answer.question)}>
              Ask again
            </button>
          ) : null}
        </div>
      ) : null}

      {live ? null : unchecked ? (
        <p className="ath-checked is-not">{unchecked}</p>
      ) : sources.length > 0 && !empty ? (
        <div className="ath-checked">
          <span className="ath-checked__k">
            <Tick />
            Numbers checked
          </span>
          <SourceChips sources={sources} />
        </div>
      ) : null}

      {!live && filed && filed.followUps.length > 0 ? (
        <div className="ath-chips">
          {filed.followUps.map((q) => (
            <button type="button" className="ath-chip" key={q} onClick={() => onAsk(q)}>
              {q}
            </button>
          ))}
        </div>
      ) : null}

      {!live && (onRate || answer.read.length > 0) ? (
        <details className="ath-more">
          <summary>
            Sources and steps
            <Chevron />
          </summary>
          <div className="ath-more__in">
            {onRate ? (
              <TurnFoot
                read={answer.read}
                meta={answer.meta}
                copyText={copyText}
                onRate={(f) => onRate(answer.meta?.chatTurnId ?? null, f)}
                onFork={onFork && answer.messageId ? () => onFork(answer.messageId!) : undefined}
              />
            ) : null}
            <HowIGotHereList read={answer.read} meta={answer.meta} />
          </div>
        </details>
      ) : null}
    </div>
  )
}

/**
 * WHILE IT IS WORKED OUT — mock-up C4A2.
 *
 * The CNE mark hops, the clock counts, and the REAL steps are listed as the
 * tools are called and come back (`askSteps`, the same log the old `Thinking`
 * drew). Three skeleton lines hold the place the answer will land in, so the
 * answer arriving grows the column downward instead of pushing anything.
 * When the engine streams the model's words before the turn settles, they
 * replace the skeleton lines as they arrive.
 */
export function ThreadThinking({
  steps,
  liveSince,
  partial = "",
  announce = true,
}: {
  steps: AskStep[]
  /** When the question was sent (epoch ms), or null for no count. */
  liveSince: number | null
  partial?: string
  /** A polite live region — the newest turn only. */
  announce?: boolean
}) {
  return (
    <div className="ath-think" aria-live={announce ? "polite" : undefined} aria-busy="true">
      <div className="ath-think__h">
        <CneMark height={22} ai={false} motion="hop" />
        <span>
          Looking it up
          {liveSince !== null ? <LiveSeconds since={liveSince} /> : null}
        </span>
      </div>
      <ul className="ath-steps">
        {steps.length === 0 ? (
          <li className="ath-step is-reading">
            <i aria-hidden="true" />
            Reading the question
          </li>
        ) : (
          steps.map((s) => {
            const label = labelFor(s.tool)
            return (
              <li
                key={s.tool}
                className={`ath-step ${s.state === "read" ? "is-read" : s.state === "failed" ? "is-failed" : "is-reading"}`}
              >
                <i aria-hidden="true" />
                {s.state === "read" ? label.done : label.running}
                {s.state === "failed" ? <em> · did not answer</em> : null}
              </li>
            )
          })
        )}
      </ul>
      {partial ? (
        <p className="ath-partial">{partial}</p>
      ) : (
        <div className="ath-skel" aria-hidden="true">
          <i />
          <i />
          <i />
        </div>
      )}
      <ThinkingNote since={liveSince} />
    </div>
  )
}

/**
 * " · 1.4 s", counted here and nowhere else.
 *
 * Its own component so the tick re-draws this one span: the count used to be
 * page state, and every tick drew the whole page again. Ten updates a second,
 * so it is never read out. Nothing is printed on the server or before the
 * first tick, so the first paint cannot disagree with it.
 */
function LiveSeconds({ since }: { since: number }) {
  const [now, setNow] = useState<number | null>(null)
  useEffect(() => {
    const tick = () => setNow(Date.now())
    tick()
    const t = setInterval(tick, 100)
    return () => clearInterval(t)
  }, [since])
  if (now === null) return null
  return <span aria-hidden="true"> · {(Math.max(0, now - since) / 1000).toFixed(1)} s</span>
}

/** After 20 seconds the line says the wait is longer than usual. */
function ThinkingNote({ since }: { since: number | null }) {
  const [slowFor, setSlowFor] = useState<number | null>(null)
  useEffect(() => {
    if (since === null) return
    const t = setTimeout(() => setSlowFor(since), Math.max(0, since + 20_000 - Date.now()))
    return () => clearTimeout(t)
  }, [since])
  return (
    <p className="ath-think__n">
      {since !== null && slowFor === since
        ? "This is taking longer than usual. You can stop it and ask again."
        : "You can keep typing. It answers in order."}
    </p>
  )
}

/** The words the model has streamed so far, for a turn in flight; "" otherwise. */
export function streamingText(state: AskState): string {
  return askStreamingText(state)
}

/** The filed verdict — while streaming, the moment it lands; after, the settled one. */
export function streamingVerdict(state: AskState): string {
  if (!askPending(state)) return askAnswer(state)?.filed?.verdict ?? ""
  return askDraft(state)?.filed?.verdict ?? ""
}

/** `direction` is the model's judgement, not the sign — "down" is bad news. */
function toneOf(f: ReturnFigure): string {
  return f.direction === "down" ? "is-bad" : f.direction === "up" ? "is-good" : ""
}

/** One chip per source, with the page it can be checked on when it has one. */
function sourcesOf(answer: AskAnswer): Array<{ label: string; href: string | null }> {
  const by = new Map<string, string | null>()
  for (const r of answer.read) {
    const label = labelFor(r.tool).short
    by.set(label, by.get(label) ?? r.page?.href ?? null)
  }
  return [...by].map(([label, href]) => ({ label, href }))
}

function lowerFirst(s: string): string {
  return s.length > 1 && s[1] !== s[1].toUpperCase() ? s[0].toLowerCase() + s.slice(1) : s
}

function Chevron() {
  return (
    <svg className="ath-chev" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M6 3.5l4.5 4.5L6 12.5" />
    </svg>
  )
}

function Tick() {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M3 8.5l3 3 7-7" />
    </svg>
  )
}

export { Chevron as ThreadChevron }
