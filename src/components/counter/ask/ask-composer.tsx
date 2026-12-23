"use client"

import { useDraft } from "@/components/counter/keep/use-draft"
import { useEffect, useEffectEvent, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react"
import { AskGlyph } from "@/components/counter/surface/ask-glyph"
import { applySlashCommand, matchSlashCommands } from "@/lib/chat/composer"
import { ASK_EFFORTS, type AskEffort } from "@/lib/counter/ask-context"

/**
 * `.composer` — the prototype's own bar (line 4610: the ask glyph, an input
 * whose placeholder names the range, a 28px accent send square), grown into
 * the dock the Sept-5 mock draws around it.
 *
 * ## What the mock added, and why each is here
 *
 * - **A textarea, not an input.** Enter sends, Shift-Enter breaks a line,
 *   and it grows to five lines then scrolls. A question about a week is
 *   often a sentence and a half; a single-line field hid the first half.
 * - **`/` opens the five shortcuts** from `src/lib/chat/composer.ts` — the
 *   same `/sales /spend /margin /price /forecast` the editorial chat had.
 *   Arrows and Tab move, Enter fills, Escape closes. Only while the value is
 *   an unfinished `/word`; the first space is the reader writing.
 * - **Send becomes Stop while a turn runs.** The same 28px square, the arrow
 *   crossfading into a stop mark with a ring that says something is in
 *   flight. Escape does the same from the textarea. A stopped turn is kept
 *   (see `Stopped`) — the question is never thrown away (F-R10).
 * - **One row** ("Ask in Motion II", 2026-09-07). The scope row that used to
 *   sit above is gone: the page head and the placeholder name the scope, and
 *   the answer's own `.scoperow--was` says when a turn was computed under a
 *   different one. The store switcher in the rail is where scope changes.
 * - **Quick / Careful** in the tools slot, where the model tag used to be
 *   printed. "gpt-5-mini · low" meant nothing to an owner; a choice with a
 *   cost in seconds does. Careful lifts the reasoning effort for the next
 *   turn (`reasoningEffortFor` in the route). Drawn only when the page owns
 *   the choice (`effort` + `onEffort`); the palette and the phone pass none.
 * - **The hints row** below appears on focus (`.dock__in:focus-within`) and
 *   whenever it has something to say that is not a shortcut — the mic's
 *   transcript, a running turn. `↵ send · ⇧↵ new line · / shortcuts · esc
 *   stop`, and the effort's cost on the right.
 *
 * `onSubmit` is called with the trimmed text and the field is cleared first,
 * so a slow send never lets the same question go twice.
 */
export function AskComposer({
  placeholder,
  onSubmit,
  busy = false,
  onStop,
  effort = null,
  onEffort,
  prefill = null,
  voice = null,
  draftKey,
  lead,
  hints = true,
  focusKey = 0,
  onType,
  onKeys,
  listbox,
}: {
  placeholder: string
  onSubmit: (question: string) => void
  /** A turn is in flight: the send square is a stop square. */
  busy?: boolean
  onStop?: () => void
  /**
   * The Quick / Careful choice beside the field, or `null` to draw no toggle
   * (the palette). Careful lifts the model's reasoning effort for the next
   * turn — `reasoningEffortFor` in the route. Owned by the page so the choice
   * outlives a send.
   */
  effort?: AskEffort | null
  onEffort?: (next: AskEffort) => void
  /** Text to place in the field (not send) — a chip that wants editing first. */
  prefill?: string | null
  /**
   * The mic — `AskVoice`, which owns listening, the live transcript and
   * reading the answer aloud. Absent: no mic.
   */
  voice?: ReactNode
  /**
   * Keep an unsent question in this browser under this key, so leaving the
   * page (or the app) and coming back finds it still in the field.
   */
  draftKey?: string
  /** What stands at the front of the field in place of the ask glyph. */
  lead?: ReactNode
  /** The keys row under the field. The bar and the homepage box draw none. */
  hints?: boolean
  /** Changes to this put the cursor in the field. 0 leaves focus alone. */
  focusKey?: number
  /** Every change to the text, for a caller that searches as it is typed. */
  onType?: (value: string) => void
  /** First look at a key press; true means the caller has dealt with it. */
  onKeys?: (e: KeyboardEvent<HTMLTextAreaElement>, value: string) => boolean
  /** The caller's own list under these keys, for a screen reader. */
  listbox?: { id: string; active: string | null } | null
}) {
  const [value, setValue, clearValueDraft] = useDraft(draftKey ?? null, "", { isEmpty: (v) => v.trim() === "" })
  const [cursor, setCursor] = useState(0)
  const ta = useRef<HTMLTextAreaElement>(null)

  const commands = matchSlashCommands(value)
  // Send turns into Stop only while there is nothing typed to send.
  const stopping = busy && value.trim() === ""
  const menuOpen = commands.length > 0
  const listId = useId()
  const optionId = (i: number) => `${listId}-${i}`

  // Grow to the text, five lines at most; the rest scrolls inside.
  const grow = () => {
    const el = ta.current
    if (!el) return
    el.style.height = "auto"
    el.style.height = `${Math.min(120, el.scrollHeight)}px`
  }
  useEffect(grow, [value])

  useEffect(() => {
    if (prefill === null) return
    setValue(prefill)
    ta.current?.focus()
  }, [prefill])

  const type = useEffectEvent((v: string) => onType?.(v))
  useEffect(() => type(value), [value])

  useEffect(() => {
    if (focusKey === 0) return
    const el = ta.current
    if (!el) return
    el.focus({ preventScroll: true })
    el.setSelectionRange(el.value.length, el.value.length)
  }, [focusKey])

  const send = () => {
    const q = value.trim()
    // NOT blocked while an answer streams: the page queues it and answers
    // in order.
    if (!q) return
    setValue("")
    clearValueDraft()
    onSubmit(q)
  }
  const take = (i: number) => {
    const c = commands[i]
    if (!c) return
    setValue(applySlashCommand(value, c))
    setCursor(0)
    ta.current?.focus()
  }

  return (
    <div className="dock__in">


      <form
        className="composer"
        onSubmit={(e) => {
          e.preventDefault()
          send()
        }}
      >
        <div className={`slash${menuOpen ? " on" : ""}`}>
          <div className="k" aria-hidden="true">Shortcuts</div>
          {/* Only while it has options: an empty listbox is announced as one. */}
          {menuOpen ? (
            <div className="slash__l" role="listbox" id={listId} aria-label="Shortcuts">
              {commands.map((c, i) => (
                <button
                  type="button"
                  role="option"
                  id={optionId(i)}
                  // Focus stays in the field; `aria-activedescendant` says which is lit.
                  tabIndex={-1}
                  aria-selected={i === cursor}
                  className={i === cursor ? "on" : undefined}
                  key={c.key}
                  // Mouse down, not click: a click would blur the textarea first
                  // and close the menu under the pointer.
                  onMouseDown={(e) => {
                    e.preventDefault()
                    take(i)
                  }}
                >
                  <code>{c.key}</code>
                  <b>{c.template}</b>
                  <span>{c.description}</span>
                </button>
              ))}
            </div>
          ) : null}
        </div>
        <label className="csr">
          {lead ?? <AskGlyph />}
          <textarea
            ref={ta}
            rows={1}
            value={value}
            onChange={(e) => {
              setValue(e.target.value)
              setCursor(0)
            }}
            onKeyDown={(e) => {
              // Enter that confirms a composed character is not a send. Safari
              // reports 229 on the key that ends the composition.
              if (e.nativeEvent.isComposing || e.keyCode === 229) return
              if (!menuOpen && onKeys?.(e, value)) return
              if (menuOpen && (e.key === "ArrowDown" || e.key === "ArrowUp" || e.key === "Tab")) {
                e.preventDefault()
                const d = e.key === "ArrowUp" ? -1 : 1
                setCursor((cursor + d + commands.length) % commands.length)
                return
              }
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault()
                if (menuOpen) take(cursor)
                else send()
                return
              }
              if (e.key === "Escape") {
                if (menuOpen) {
                  e.preventDefault()
                  setValue(value + " ")
                } else if (stopping && onStop) {
                  e.preventDefault()
                  onStop()
                }
              }
            }}
            placeholder={placeholder}
            aria-label="Ask a question"
            aria-autocomplete="list"
            aria-controls={menuOpen ? listId : listbox?.id}
            aria-activedescendant={menuOpen ? optionId(Math.min(cursor, commands.length - 1)) : (listbox?.active ?? undefined)}
          />
        </label>
        <div className="tools">
          {effort !== null && onEffort ? (
            <div className="effort" role="group" aria-label="How hard to think">
              {ASK_EFFORTS.map((e) => (
                <button
                  type="button"
                  key={e.id}
                  aria-pressed={effort === e.id}
                  onClick={() => onEffort(e.id)}
                >
                  {e.label}
                </button>
              ))}
            </div>
          ) : null}
          {voice}
          <button
            className={`sendbtn${stopping ? " busy" : ""}`}
            type={stopping ? "button" : "submit"}
            aria-label={stopping ? "Stop" : "Send"}
            onClick={stopping ? onStop : undefined}
          >
            <span className="ic send">
              {/* `svg('up')`, prototype line 2949, emitted as `svg()` writes it. */}
              <svg
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                strokeWidth={1.5}
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M8 13V3M4 6.5L8 2.8l4 3.7" />
              </svg>
            </span>
            <span className="ic stop">
              <i />
            </span>
          </button>
        </div>
      </form>

      {/*
        * THE HINTS ROW SHOWS ON FOCUS (`.dock__in:focus-within .hints`), and
        * whenever it has something to say that is not a shortcut — the mic's
        * transcript, a running turn. At rest the dock is one row; the keys
        * appear the moment the field has focus, which is when a reader
        * reaches for them. The right-hand slot names the effort chosen and
        * what it costs in seconds, in place of the model tag it used to print
        * ("gpt-5-mini · low" meant nothing to an owner).
        */}
      {hints ? <div className={`hints${busy ? " on" : ""}`} aria-live="polite">
        <span>
          <kbd>↵</kbd> send
        </span>
        <span>
          <kbd>⇧↵</kbd> new line
        </span>
        <span>
          <kbd>/</kbd> shortcuts
        </span>
        <span>
          <kbd>esc</kbd> stop
        </span>
        <span>
          {busy ? "reading… esc to stop" : (ASK_EFFORTS.find((e) => e.id === effort)?.hint ?? "")}
        </span>
      </div> : null}
    </div>
  )
}
