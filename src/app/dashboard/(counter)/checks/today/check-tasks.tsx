"use client"

import { useLayoutEffect, useRef, useState } from "react"
import { useSurfaceHref } from "@/components/counter"
import { IntentLink } from "@/components/counter/shell/intent-link"
import { MAX_MESSAGE_CHARS, messageText } from "@/lib/checks/message-types"
import type { TaskLine } from "@/lib/counter/adapters/checks"
import { checkTaskHref } from "@/lib/counter/links"
import { Lightbox, markPhotoSrc } from "../checks-ui"
import { Icon } from "./icons"
import { PausedNote } from "./store-tools"
import type { ChatLine, Chats } from "./use-chats"
import { taskSections, type Picked } from "./view"

/** Asks the list to show one task: scroll to it and pulse it. `n` makes a second ask for the same task a new one. */
export type Jump = { itemId: string; n: number }

/**
 * The whole list of one check, by section: who ticked each task and when, its
 * note and photo, and what was said about it. "Comment" writes on the task
 * itself, which highlights it on the crew's list.
 */
export function CheckTasks({ picked, today, chats, jump }: { picked: Picked; today: string; chats: Chats; jump: Jump | null }) {
  const { cell, store, name, label, kind } = picked
  const chat = chats.chatOf(store.id, kind)
  const sections = taskSections(cell, chat)
  const to = store.writesTo[picked.index]
  const [writing, setWriting] = useState<string | null>(null)
  const [photo, setPhoto] = useState<{ id: string; task: string } | null>(null)
  const box = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    if (!jump) return
    const el = box.current?.querySelector<HTMLElement>(`[data-item="${CSS.escape(jump.itemId)}"]`)
    if (!el) return
    el.scrollIntoView({ block: "center" })
    el.classList.remove("is-found")
    // Read back, so asking for the same task again plays the pulse again.
    void el.offsetWidth
    el.classList.add("is-found")
  }, [jump])

  // What was said on this day's list. A comment written on a check already
  // sent goes to the next one, so it shows here too, saying which.
  const said = (itemId: string | null) =>
    itemId === null
      ? []
      : chat.messages.filter((m) => m.item?.id === itemId && (m.day === cell.day || (m.day === to?.day && (cell.day === today || chats.sentHere(m.id)))))

  return (
    <div className="cks-tasks" ref={box}>
      {store.paused && <PausedNote storeId={store.id} since={store.paused} />}
      {!cell.live && cell.tile.tone === "miss" && cell.done === 0 && <p className="cks-empty">Nobody opened this check, so nothing was ticked.</p>}
      {cell.onShift.length > 0 && <p className="cks-empty">On the schedule then: {cell.onShift.join(", ")}.</p>}
      {sections.length === 0 && <p className="cks-empty">{cell.tile.tone === null ? `${cell.label}.` : "No task list was saved for this check."}</p>}
      {sections.map((s) => (
        <section key={s.section}>
          <h4>
            {s.section}
            <span>
              {s.items.filter((i) => i.done).length} of {s.items.length}
            </span>
          </h4>
          <ul>
            {s.items.map((i) => {
              const comments = said(i.itemId)
              const own = i.itemId ? chat.messages.find((m) => m.id === i.itemId && m.extra) : undefined
              const open = writing !== null && writing === i.itemId
              return (
                <Task
                  key={i.itemId ?? i.item}
                  line={i}
                  missed={!i.done && cell.tile.tone !== null && !cell.live}
                  href={checkTaskHref({ storeId: store.id, kind, item: i.itemId ?? i.item, day: cell.day })}
                  comments={comments}
                  forLater={(m) => (m.day !== cell.day && to ? to.label : null)}
                  onRetry={chats.retry}
                  onPhoto={i.photoId ? () => setPhoto({ id: i.photoId!, task: i.item }) : undefined}
                  // An extra task is gone after its day, and a repeating one may not be on the next list, so there is none to write on.
                  onComment={i.itemId && !open && ((!own && !i.repeat) || to?.day === cell.day) ? () => setWriting(i.itemId) : undefined}
                >
                  {open && (
                    <CommentBox
                      task={i.item}
                      hint={to && to.day !== cell.day ? `They see it on ${to.label}` : "Your comment"}
                      onCancel={() => setWriting(null)}
                      onSend={(text) => {
                        chats.send({ storeId: store.id, kind, day: to?.day ?? cell.day, text, item: { id: i.itemId!, en: i.item } })
                        setWriting(null)
                      }}
                    />
                  )}
                </Task>
              )
            })}
          </ul>
        </section>
      ))}
      {photo && (
        <Lightbox photo={{ id: photo.id, section: photo.task }} src={markPhotoSrc(photo.id)} caption={`${name} · ${label}`} onClose={() => setPhoto(null)} />
      )}
    </div>
  )
}

function Task({
  line,
  missed,
  href: to,
  comments,
  forLater,
  onRetry,
  onPhoto,
  onComment,
  children,
}: {
  line: TaskLine
  missed: boolean
  href: string
  comments: ChatLine[]
  forLater: (m: ChatLine) => string | null
  onRetry: (id: string) => void
  onPhoto?: () => void
  onComment?: () => void
  children: React.ReactNode
}) {
  const href = useSurfaceHref()
  const when = [line.at, line.by, line.late ? "late" : null, line.photo && !line.photoId ? "photo" : null].filter(Boolean).join(" · ")
  return (
    <li data-item={line.itemId ?? undefined} data-done={line.done || undefined} data-missed={missed || undefined} data-said={comments.length > 0 || Boolean(children) || undefined}>
      <span className="cks-tick">{line.done ? <Icon name="tick" /> : missed ? <Icon name="cross" /> : null}</span>
      <div className="cks-task">
        {missed ? (
          <IntentLink className="cks-task__miss" href={href(to)}>
            {line.item}
          </IntentLink>
        ) : (
          <span>{line.item}</span>
        )}
        {(line.done || missed) && (
          <small>
            {missed ? "Missed" : when}
          </small>
        )}
        {line.repeat && <small>{line.repeat}</small>}
        {line.note && <small className="cks-task__note">Note: {line.note}</small>}
        {comments.map((m) => {
          const later = forLater(m)
          return (
            <small key={m.id} className="cks-task__said">
              <b>{m.mine ? "You" : m.by}:</b> {messageText(m, "en").text || "Photo"}
              {later && <span> For {later}.</span>}
              {m.state === "failed" && (
                <button type="button" onClick={() => onRetry(m.id)}>
                  {m.error ?? "Not sent."} Try again
                </button>
              )}
            </small>
          )
        })}
        {children}
      </div>
      {onPhoto && (
        <button type="button" className="cks-thumb" onClick={onPhoto} aria-label={`Open ${line.item} photo`}>
          <img src={markPhotoSrc(line.photoId!, "thumb")} alt="" loading="lazy" width={44} height={44} />
        </button>
      )}
      {onComment && (
        <button type="button" className="cks-say" onClick={onComment} aria-label={`Comment on ${line.item}`}>
          {comments.length > 0 ? "Reply" : "Comment"}
        </button>
      )}
    </li>
  )
}

function CommentBox({ task, hint, onSend, onCancel }: { task: string; hint: string; onSend: (text: string) => void; onCancel: () => void }) {
  const [text, setText] = useState("")
  return (
    <form
      className="cks-inline"
      onSubmit={(e) => {
        e.preventDefault()
        if (text.trim()) onSend(text.trim())
      }}
    >
      <input
        autoFocus
        className="cks-field"
        value={text}
        maxLength={MAX_MESSAGE_CHARS}
        placeholder={hint}
        aria-label={`Comment on ${task}`}
        autoComplete="off"
        enterKeyHint="send"
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== "Escape") return
          // Closes the field, not the phone's full-screen check around it.
          e.preventDefault()
          e.stopPropagation()
          onCancel()
        }}
      />
      <button type="submit" className="cks-ic" data-go aria-label="Send">
        <Icon name="send" />
      </button>
      <button type="button" className="cks-ic" aria-label="Cancel" onClick={onCancel}>
        <Icon name="cross" />
      </button>
    </form>
  )
}
