"use client"

import { useEffect, useLayoutEffect, useRef, useState } from "react"
import { flushSync } from "react-dom"
import { dayDate, newMessageId, MAX_EXTRA_TASK_CHARS, MAX_MESSAGE_CHARS, messageText, openOn, sentAt } from "@/lib/checks/message-types"
import { nextDue, repeatWords, type RepeatDays } from "@/lib/checks/repeats"
import { addCheckRepeat } from "@/lib/counter/actions/checks"
import { checklistHref } from "@/lib/counter/links"
import { unfold } from "@/lib/checks/unfold"
import { useSurfaceHref } from "@/components/counter"
import { IntentLink } from "@/components/counter/shell/intent-link"
import type { TaskLine } from "@/lib/counter/adapters/checks"
import { Lightbox } from "../checks-ui"
import { daysPicked, RepeatPick } from "../repeat-days"
import { Icon } from "./icons"
import { MenuWords, RoundMenu } from "./menu"
import type { ChatLine, Chats, LiveChat } from "./use-chats"
import { clock, dayHead, taskSections, type Picked, type Store } from "./view"

/**
 * The conversation of one store's check, the way Messages on a phone reads:
 * ours on the right, crew on the left, the task a message is about as a card
 * inside its bubble. Loaded on its own, after the page is up.
 */
/** All the conversation reads of the picked check, so History can show it for a day that is not on Today. */
type ChatOf = Omit<Picked, "cell" | "store"> & { store: Pick<Store, "id" | "week" | "writesTo"> }

export function CheckChat({
  picked,
  today,
  chats,
  sheet,
  onFind,
  onTasks,
}: {
  picked: ChatOf
  today: string
  chats: Chats
  /** On a phone the composer's menu comes up from the foot of the screen. */
  sheet: boolean
  onFind: (itemId: string, day: string) => void
  onTasks: () => void
}) {
  const { store, kind } = picked
  const chat = chats.chatOf(store.id, kind)
  const last = chat.messages.findLast((m) => !m.fromOwner)?.at ?? 0
  /** How far the server says this owner has read. `markRead` knows what it has said since. */
  const told = chat.reads.find((r) => r.me)?.seenTo ?? 0
  const { markRead } = chats
  // Read means on screen: not while the window is hidden behind another.
  useEffect(() => {
    if (last === 0) return
    const read = () => {
      if (!document.hidden && told < last) void markRead(store.id, kind, last)
    }
    read()
    document.addEventListener("visibilitychange", read)
    window.addEventListener("online", read)
    return () => {
      document.removeEventListener("visibilitychange", read)
      window.removeEventListener("online", read)
    }
  }, [store.id, kind, last, told, markRead])
  return (
    <div className="cks-chat">
      <Log picked={picked} today={today} chat={chat} chats={chats} onFind={onFind} />
      <Composer key={`${store.id}:${kind}`} picked={picked} chats={chats} sheet={sheet} onTasks={onTasks} />
    </div>
  )
}

/** What was typed and not sent, by conversation, kept while another tab, check or page is open. */
const drafts = new Map<string, string>()

/** Minutes of quiet after which the time is said again. */
const GAP_MS = 60 * 60_000

function Log({ picked, today, chat, chats, onFind }: { picked: ChatOf; today: string; chat: LiveChat; chats: Chats; onFind: (itemId: string, day: string) => void }) {
  const box = useRef<HTMLDivElement>(null)
  const pinned = useRef(true)
  // The ones here when it opened are simply there; only a new one rises.
  const [atOpen] = useState(() => new Set(chat.messages.map((m) => m.id)))
  const [asking, setAsking] = useState<string | null>(null)
  const [photo, setPhoto] = useState<{ src: string; by: string } | null>(null)
  /** Crew's messages not opened yet when this opened: they show whatever their day. */
  const [unread] = useState(() => new Set(chat.unread > 0 ? chat.messages.filter((m) => !m.fromOwner).slice(-chat.unread).map((m) => m.id) : []))
  const [all, setAll] = useState(false)
  // Past midnight the night check still going is yesterday's: that is "today" here.
  const writes = picked.store.writesTo[picked.index]?.day ?? today
  const now = writes < today ? writes : today
  const day = picked.day < now ? picked.day : now
  const { list, earlier } = openOn(chat.messages, day, (m) => unread.has(m.id) || !atOpen.has(m.id))
  const messages = all ? list : list.slice(earlier)
  const count = chat.messages.length
  const own = chat.messages.at(-1)?.mine ?? false

  useLayoutEffect(() => {
    const el = box.current
    if (el && (pinned.current || own)) el.scrollTop = el.scrollHeight
  }, [count, own])
  // A past day opens on that day, not on what was said since.
  useLayoutEffect(() => {
    const el = box.current
    if (!el || day === now) return
    const head = el.querySelector<HTMLElement>(`[data-day="${day}"]`)
    if (!head) return
    el.scrollTop += head.getBoundingClientRect().top - el.getBoundingClientRect().top - 12
    pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60
  }, [day, now])
  // The keyboard or a longer message takes height from the log: stay at the end.
  useEffect(() => {
    const el = box.current
    if (!el || typeof ResizeObserver === "undefined") return
    const ro = new ResizeObserver(() => {
      if (pinned.current) el.scrollTop = el.scrollHeight
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const lastMine = messages.findLastIndex((m) => m.fromOwner)
  const tasks = new Map(
    picked.store.week.flatMap((w) => {
      const c = w.cells[picked.index]
      return c ? taskSections(c, chat).flatMap((s) => s.items.flatMap((i) => (i.itemId ? [[`${w.day}:${i.itemId}`, { line: i, section: s.section }] as const] : []))) : []
    }),
  )
  return (
    <div
      className="cks-log2"
      role="log"
      aria-label={`Messages with ${picked.name} ${picked.label}`}
      tabIndex={0}
      ref={box}
      onScroll={(e) => {
        const el = e.currentTarget
        pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60
      }}
    >
      {count === 0 && (
        <p className="cks-empty">
          No messages yet. Crew see what you write the next time they open {picked.name} · {picked.label}.
        </p>
      )}
      {earlier > 0 && !all && (
        <button
          type="button"
          className="cks-earlier"
          onClick={() => unfold(box.current, () => flushSync(() => setAll(true)), window.matchMedia("(prefers-reduced-motion: reduce)").matches)}
        >
          Earlier messages ({earlier})
        </button>
      )}
      {count > 0 && messages.length === 0 && (
        <>
          <h4 className="cks-m__head">{dayHead(day, now)}</h4>
          <p className="cks-none">{day === now ? "No messages yet today." : "No messages that day."}</p>
        </>
      )}
      {messages.map((m, i) => {
        const before = messages[i - 1]
        const newDay = !before || before.day !== m.day
        const pause = newDay || m.at - before.at > GAP_MS
        const first = pause || before.by !== m.by || before.fromOwner !== m.fromOwner
        const next = messages[i + 1]
        const tail = !next || next.by !== m.by || next.fromOwner !== m.fromOwner || next.day !== m.day || next.at - m.at > GAP_MS
        const itemId = m.item?.id ?? (m.extra ? m.id : null)
        const at = itemId ? tasks.get(`${m.day}:${itemId}`) : undefined
        return (
          <div key={m.id} className="cks-m" data-me={m.fromOwner || undefined} data-tail={tail || undefined} data-new={!atOpen.has(m.id) || undefined}>
            {newDay && (
              <h4 className="cks-m__head" data-day={m.day}>
                {dayHead(m.day, now)}
              </h4>
            )}
            {pause && <span className="cks-m__day">{sentAt(m)}</span>}
            {first && !m.mine && <span className="cks-m__by">{m.by}</span>}
            <div className="cks-m__row">
              {!m.fromOwner && (
                <span className="cks-av" data-tone={tail ? toneOf(m.by) : undefined} aria-hidden>
                  {tail ? m.by[0] : ""}
                </span>
              )}
              <Bubble
                m={m}
                task={at}
                section={at?.section}
                label={picked.label}
                onFind={itemId && at ? () => onFind(itemId, m.day) : undefined}
                onPhoto={(src) => setPhoto({ src, by: m.by })}
                onAsk={m.mine && m.state !== "sending" ? () => setAsking((a) => (a === m.id ? null : m.id)) : undefined}
              />
            </div>
            {asking === m.id && (
              <span className="cks-m__undo">
                {m.extra ? "This takes the task off their list too." : "Crew won’t see it any more."}
                <button
                  type="button"
                  onClick={() => {
                    setAsking(null)
                    void chats.unsend(m.id)
                  }}
                >
                  Unsend
                </button>
                <button type="button" onClick={() => setAsking(null)}>
                  Keep
                </button>
              </span>
            )}
            {chats.problem?.id === m.id && (
              <span className="cks-m__st" data-bad role="alert">
                {chats.problem.text}
              </span>
            )}
            {m.state === "failed" ? (
              <span className="cks-m__st" data-bad role="alert">
                {m.error ?? "Not sent."}
                <button type="button" onClick={() => chats.retry(m.id)}>
                  Try again
                </button>
                <button type="button" onClick={() => void chats.unsend(m.id)}>
                  Delete
                </button>
              </span>
            ) : (
              i === lastMine && <span className="cks-m__st">{sentWords(m, chat, picked)}</span>
            )}
          </div>
        )
      })}
      {photo && <Lightbox photo={{ id: "", section: "Message" }} src={photo.src} caption={photo.by} onClose={() => setPhoto(null)} />}
    </div>
  )
}

/** Which of three quiet tones a person's initial sits on; the same one every time. */
const toneOf = (name: string) => [...name].reduce((n, c) => n + c.charCodeAt(0), 0) % 3

/** Under our last message: who has read it, else when they will. */
function sentWords(m: ChatLine, chat: LiveChat, picked: ChatOf): string {
  if (m.state === "sending") return "Sending"
  const read = chat.reads.filter((r) => !r.owner && r.seenTo >= m.at)
  if (read.length > 0) return `Read by ${read.map((r) => `${r.by} ${clock(r.readAt)}`).join(", ")}`
  const to = picked.store.writesTo[picked.index]
  // Its check is over: crew are no longer shown it as new (`stillAsks`).
  if (to && m.day < to.day) return `Nobody opened it. It was for ${dayDate(m.day)}.`
  return to?.day === m.day ? `Sent. They see it on ${to.label}.` : "Sent"
}

function Bubble({
  m,
  task,
  section,
  label,
  onFind,
  onPhoto,
  onAsk,
}: {
  m: ChatLine
  task?: { line: TaskLine }
  section?: string
  label: string
  onFind?: () => void
  onPhoto: (src: string) => void
  onAsk?: () => void
}) {
  const [original, setOriginal] = useState(false)
  const { text, translated } = messageText(m, "en")
  const full = m.photoUrl ?? `/api/checks/messages/photo/${m.id}`
  const card = m.item?.en ?? (m.extra ? text : null)
  const done = task?.line.done
  const under = done
    ? `Done ${[task!.line.at, task!.line.by].filter(Boolean).join(" · ")}`
    : m.extra
      ? `Extra task${m.photoRequired ? ", with a photo" : ""}`
      : (section ?? "On the list")
  const words = original ? m.text : text
  // A long press asks too: on a phone a bubble that is all task card has little
  // else to tap. The click that ends the press must not open the card.
  const hold = useRef<{ id: number; fired: boolean }>({ id: 0, fired: false })
  const press = onAsk && {
    onPointerDown: () => {
      window.clearTimeout(hold.current.id)
      hold.current = {
        fired: false,
        id: window.setTimeout(() => {
          hold.current.fired = true
          onAsk()
        }, 450),
      }
    },
    onPointerUp: () => window.clearTimeout(hold.current.id),
    onPointerCancel: () => window.clearTimeout(hold.current.id),
    onPointerLeave: () => window.clearTimeout(hold.current.id),
    onClickCapture: (e: React.MouseEvent) => {
      if (!hold.current.fired) return
      hold.current.fired = false
      e.stopPropagation()
      e.preventDefault()
    },
  }
  const inside = card && (
    <>
      <span className="cks-tick">{done && <Icon name="tick" />}</span>
      <span>
        {card}
        <small>{under}</small>
      </span>
    </>
  )
  return (
    <div className="cks-b">
      <div className="cks-b__in" onClick={onAsk} {...press}>
        {inside &&
          (onFind ? (
            <button
              type="button"
              className="cks-ref"
              data-done={done || undefined}
              aria-label={`Show ${card} on the list`}
              onClick={(e) => {
                e.stopPropagation()
                onFind()
              }}
            >
              {inside}
            </button>
          ) : (
            <span className="cks-ref" data-done={done || undefined}>
              {inside}
            </span>
          ))}
        {m.photo && (
          <button
            type="button"
            className="cks-pic"
            aria-label={`Open the photo from ${m.by}`}
            onClick={(e) => {
              e.stopPropagation()
              onPhoto(full)
            }}
          >
            <img src={m.photoUrl ?? `${full}?size=thumb`} alt="" loading="lazy" />
          </button>
        )}
        {m.photoGone && <small className="cks-b__gone">Photo deleted to save space</small>}
        {!m.extra && words && <span className="cks-b__t">{words}</span>}
      </div>
      {onAsk && (
        <button type="button" className="cks-b__more" aria-label="Unsend this message" onClick={onAsk}>
          <Icon name="more" />
        </button>
      )}
      {translated && (
        <button type="button" className="cks-b__es" aria-pressed={original} onClick={() => setOriginal((o) => !o)}>
          {original ? "Show in English" : "Translated from Spanish"}
        </button>
      )}
    </div>
  )
}

function Composer({
  picked,
  chats,
  sheet,
  onTasks,
}: {
  picked: ChatOf
  chats: Chats
  sheet: boolean
  onTasks: () => void
}) {
  const { store, name, label, kind, index } = picked
  const key = `${store.id}:${kind}`
  const [text, setText] = useState(() => drafts.get(key) ?? "")
  const [extra, setExtra] = useState(false)
  const [photoRequired, setPhotoRequired] = useState(false)
  const [everyStore, setEveryStore] = useState(false)
  /** Which days the extra task comes back on; null is just once. */
  const [repeat, setRepeat] = useState<RepeatDays | null>(null)
  const [saving, setSaving] = useState(false)
  /** What became of the repeating task last sent: it is on the list, not in the conversation. */
  const [said, setSaid] = useState<{ text: string; bad?: boolean } | null>(null)
  /** Kept when a save fails, so trying again never adds it twice. */
  const repeatId = useRef<string | null>(null)
  const href = useSurfaceHref()
  const [photo, setPhoto] = useState<{ file: File; url: string } | null>(null)
  const field = useRef<HTMLTextAreaElement>(null)
  const file = useRef<HTMLInputElement>(null)
  const to = store.writesTo[index]
  const open = store.week.some((w) => w.day === to?.day && w.cells[index]?.live)
  // The last message sent already says when they will see it.
  const told = chats.chatOf(store.id, kind).messages.findLast((m) => m.fromOwner)?.day === to?.day
  const night = label === "Night"
  const type = (t: string) => {
    setText(t)
    drafts.set(key, t)
  }
  const repeating = extra && repeat !== null
  const ready = !saving && (repeating ? text.trim() !== "" && daysPicked(repeat) : text.trim() !== "" || (photo !== null && !extra))
  const clear = () => {
    type("")
    setExtra(false)
    setRepeat(null)
    setPhotoRequired(false)
    setEveryStore(false)
    setPhoto(null)
    repeatId.current = null
  }
  const saveRepeat = async (days: RepeatDays) => {
    setSaving(true)
    setSaid(null)
    repeatId.current ??= newMessageId()
    const r = await addCheckRepeat({
      id: repeatId.current,
      kind: kind as "MORNING" | "EVENING",
      storeId: store.id,
      everyStore,
      text: text.trim(),
      photoRequired,
      ...days,
    }).catch(() => ({ ok: false as const, error: "That didn’t go through. Try again." }))
    setSaving(false)
    if (!r.ok) return setSaid({ text: r.error, bad: true })
    setSaid({ text: `Added. ${repeatWords(days)}${r.first ? `, starting ${dayDate(r.first)}` : ""}.` })
    clear()
  }
  const send = () => {
    if (!ready) return
    if (repeating) return void saveRepeat(repeat)
    setSaid(null)
    chats.send({ storeId: store.id, kind, day: to?.day ?? picked.day, text: text.trim(), extra, photoRequired: extra && photoRequired, photo: photo?.file ?? null, everyStore })
    clear()
    field.current?.focus()
  }
  const focus = () => field.current?.focus()
  const start = to?.day ?? picked.day
  const firstDay = repeat && nextDue({ ...repeat, startsOn: start, endsOn: null }, start)
  return (
    <div className="cks-cmp">
      {to && !open && !told && <p className="cks-cmp__when">They see it on {to.label}.</p>}
      {said && (
        <p className="cks-cmp__when" role={said.bad ? "alert" : "status"}>
          {said.text}{" "}
          {!said.bad && <IntentLink href={href(checklistHref({ storeId: store.id, kind }))}>See repeating tasks</IntentLink>}
        </p>
      )}
      {extra && (
        <div className="cks-att">
          <span>
            New extra task
            <small>
              {repeat ? (daysPicked(repeat) ? `${repeatWords(repeat)}${firstDay ? `, from ${dayDate(firstDay)}` : ""}` : "Pick at least one day") : `On ${to?.label ?? `the ${label} check`} only`}{photoRequired ? ", with a photo" : ""}
            </small>
          </span>
          <button type="button" aria-pressed={photoRequired} onClick={() => setPhotoRequired((p) => !p)}>
            {photoRequired ? "No photo" : "Ask for a photo"}
          </button>
          <button type="button" aria-label="Not an extra task" disabled={saving} onClick={() => (setExtra(false), setRepeat(null), (repeatId.current = null))}>
            <Icon name="cross" />
          </button>
        </div>
      )}
      {extra && <RepeatPick once value={repeat} day={start} onChange={setRepeat} />}
      {everyStore && (
        <div className="cks-att">
          <span>
            To every store
            <small>Each one&apos;s {label} check gets it</small>
          </span>
          <button type="button" aria-label={`Only to ${name}`} onClick={() => setEveryStore(false)}>
            <Icon name="cross" />
          </button>
        </div>
      )}
      {photo && (
        <div className="cks-att">
          <img src={photo.url} alt="" width={44} height={44} />
          <span>
            Photo<small>{repeating ? "A repeating task can’t keep it" : "Goes with your message"}</small>
          </span>
          <button type="button" aria-label="Remove the photo" onClick={() => setPhoto(null)}>
            <Icon name="cross" />
          </button>
        </div>
      )}
      <form
        onSubmit={(e) => {
          e.preventDefault()
          send()
        }}
      >
        <RoundMenu icon="plus" label="Add a task or photo" up sheet={sheet}>
          {(close) => (
            <>
              <button
                type="button"
                role="menuitem"
                tabIndex={-1}
                onClick={() => {
                  close()
                  setExtra(true)
                  focus()
                }}
              >
                <Icon name="plus" />
                <MenuWords sub={night ? "Something to tick off, for one night or on certain nights" : "Something to tick off, for one day or on certain days"}>Extra task</MenuWords>
              </button>
              <button
                type="button"
                role="menuitem"
                tabIndex={-1}
                onClick={() => {
                  close()
                  onTasks()
                }}
              >
                <Icon name="task" />
                <MenuWords sub="Highlights it on their list with your words">Comment on a task</MenuWords>
              </button>
              <button
                type="button"
                role="menuitem"
                tabIndex={-1}
                onClick={() => {
                  close()
                  file.current?.click()
                }}
              >
                <Icon name="camera" />
                <MenuWords sub="Show what you mean">Photo</MenuWords>
              </button>
              <button
                type="button"
                role="menuitem"
                tabIndex={-1}
                onClick={() => {
                  close()
                  setEveryStore(true)
                  focus()
                }}
              >
                <Icon name="stores" />
                <MenuWords sub={`The same words to each store's ${label} check`}>Send to every store</MenuWords>
              </button>
            </>
          )}
        </RoundMenu>
        <input
          ref={file}
          type="file"
          accept="image/*"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0]
            e.target.value = ""
            if (f) setPhoto({ file: f, url: URL.createObjectURL(f) })
          }}
        />
        <textarea
          readOnly={saving}
          ref={field}
          className="cks-field"
          rows={1}
          value={text}
          maxLength={extra ? MAX_EXTRA_TASK_CHARS : MAX_MESSAGE_CHARS}
          enterKeyHint="send"
          autoComplete="off"
          aria-label={extra ? "What needs doing" : `Message ${name} ${label}`}
          placeholder={extra ? "What needs doing?" : everyStore ? "Message every store" : `Message ${name}`}
          onChange={(e) => type(e.target.value)}
          onKeyDown={(e) => {
            // Shift+Enter is a new line; an accent being composed is not a send.
            if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return
            e.preventDefault()
            send()
          }}
        />
        <button type="submit" className="cks-ic" data-go data-ready={ready || undefined} aria-label="Send">
          <Icon name="send" />
        </button>
      </form>
    </div>
  )
}
