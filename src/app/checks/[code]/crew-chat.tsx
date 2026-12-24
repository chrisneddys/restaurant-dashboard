"use client"

import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type FormEvent } from "react"
import { flushSync } from "react-dom"
import type { ActiveCheck } from "@/lib/checks/crew"
import { dayDate, daysBack, MAX_MESSAGE_CHARS, messageText, openOn, sentAt, type CheckChat, type CheckChatMessage } from "@/lib/checks/message-types"
import { unfold } from "@/lib/checks/unfold"
import type { ChatState, ChatStore, MessageItem, WaitingMessage } from "./chat-store"
import { saidIn, type Lang, type Tx } from "./crew-strings"
import { Avatar, firstName, Icon, LangToggle, localText, type readTasks } from "./crew-bits"

/**
 * The conversation on a check, over the list.
 *
 * Its own module so the page loads it with next/dynamic: it stays out of the
 * checklist's first load, and the page fetches it as soon as it is up, so it
 * still opens in a back room with no signal.
 */

/** A pause this long gets the time written above what comes next. */
const GAP_MS = 60 * 60_000
/** Not read and older than this folds away like the rest: someone new would open on weeks of it. */
const NEW_FOR_DAYS = 7

/** "Today, Thu Dec 24". A message for a day still to come says so. */
function dayName(day: string, today: string, t: Tx, lang: Lang): string {
  const date = dayDate(day, lang === "es" ? "es-US" : "en-US")
  const back = daysBack(day, today)
  return back < 0 ? t.forDay(date) : back === 0 ? `${t.today}, ${date}` : back === 1 ? `${t.yesterday}, ${date}` : date
}

type Props = {
  t: Tx
  lang: Lang
  setLang: (l: Lang) => void
  store: string
  active: ActiveCheck
  tasks: ReturnType<typeof readTasks>
  state: ChatState
  chat: ChatStore
  now: () => number
  /** Opened by itself after the PIN: the way on to the tasks is a big button. */
  first: boolean
  /** The task a new message is about. */
  about: MessageItem | null
  photo: { blob: Blob; url: string } | null
  onAbout: (item: MessageItem | null) => void
  onCamera: () => void
  onDropPhoto: () => void
  /** Leaves for the list, on this task when given. */
  onList: (itemId?: string) => void
}

export default function CrewChat(props: Props) {
  const { t, lang, setLang, store, active, tasks, state, chat, now, first, about, photo, onAbout, onCamera, onDropPhoto, onList } = props
  const root = useRef<HTMLDivElement>(null)
  const log = useRef<HTMLDivElement>(null)
  /** Nothing newer is below the screen, so a new message may scroll itself in. */
  const atEnd = useRef(true)
  const [below, setBelow] = useState(false)
  const [zoom, setZoom] = useState<string | null>(null)
  /** Opens a photo, or swaps the one open (`was`) for a sharper copy if it is still open. */
  const show = (url: string, was?: string) => setZoom((z) => (was === undefined || z === was ? url : z))
  // Where "New" was when the conversation opened. It stays put while they read.
  const [newFrom, setNewFrom] = useState(state.chat ? state.seenTo : null)
  if (newFrom === null && state.chat) setNewFrom(state.seenTo)

  // Keeps the conversation exactly as tall as what can be seen. An iPhone's
  // keyboard covers the page instead of shrinking it, so `dvh` alone would
  // leave the message box behind the keyboard.
  useLayoutEffect(() => {
    const vv = window.visualViewport
    if (!vv) return
    const fit = () => {
      const el = root.current
      // Pinched in: the visible part is a detail of the page, not its size.
      if (!el || vv.scale > 1.01) return
      el.style.height = `${vv.height}px`
      el.style.top = `${vv.offsetTop}px`
      el.toggleAttribute("data-keys", window.innerHeight - vv.height > 120)
      if (atEnd.current && log.current) log.current.scrollTop = log.current.scrollHeight
    }
    fit()
    vv.addEventListener("resize", fit)
    vv.addEventListener("scroll", fit)
    return () => {
      vv.removeEventListener("resize", fit)
      vv.removeEventListener("scroll", fit)
    }
  }, [])

  // The list underneath keeps its place and cannot be scrolled by accident.
  useEffect(() => {
    const html = document.documentElement
    const was = html.style.overflow
    html.style.overflow = "hidden"
    root.current?.focus({ preventScroll: true })
    return () => {
      html.style.overflow = was
    }
  }, [])
  const leave = useEffectEvent(() => (zoom ? setZoom(null) : onList()))
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // A sheet over the conversation (the camera) takes its own Escape.
      if (e.key === "Escape" && root.current?.contains(document.activeElement)) leave()
    }
    document.addEventListener("keydown", onKey)
    return () => document.removeEventListener("keydown", onKey)
  }, [])

  const messages = state.chat?.messages ?? []
  const count = messages.length + state.waiting.length
  const lastWaiting = state.waiting.at(-1)?.id
  const placed = useRef(false)
  const sent = useRef(lastWaiting)
  // Opens on the first new message, or at the end. After that, what this
  // person sends always scrolls in; anyone else's only if they are at the end.
  const place = useEffectEvent(() => {
    const el = log.current
    if (!el || !state.chat) return
    if (!placed.current) {
      placed.current = true
      const line = el.querySelector<HTMLElement>(".crw__newline")
      // From its day heading, when it is the first of a day.
      el.scrollTop = line ? line.closest<HTMLElement>(".crw__mg")!.offsetTop - 4 : el.scrollHeight
      return
    }
    const mine = lastWaiting !== undefined && lastWaiting !== sent.current
    sent.current = lastWaiting
    if (atEnd.current || mine) scrollToEnd(el)
    else setBelow(true)
  })
  const loaded = state.chat !== null
  useLayoutEffect(() => place(), [count, lastWaiting, loaded])

  const seen = useEffectEvent((at: number) => chat.seen(at))
  const lastTheirs = messages.findLast((m) => !m.mine)?.at ?? 0
  useEffect(() => watchSeen(log.current, seen), [lastTheirs])

  const send = (text: string) => {
    chat.send(text, about, photo?.blob)
    onAbout(null)
    onDropPhoto()
  }

  const people = [...new Set([...messages].reverse().filter((m) => !m.mine).map((m) => `${m.fromOwner ? "o" : "c"}${m.by}`))]
    .map((p) => ({ owner: p[0] === "o", name: p.slice(1) }))
    .sort((a, b) => Number(b.owner) - Number(a.owner))
  const title = `${store} ${active.label[lang]}`

  return (
    <div ref={root} className="crw__chat" role="dialog" aria-modal="true" aria-label={`${t.messages}, ${title}`} tabIndex={-1}>
      <div className="crw__chatin">
        <div className="crw__chh">
          <button type="button" className="crw__back" onClick={() => onList()}>
            <Icon name="back" size={20} /> {t.toList}
          </button>
          <div className="who">
            {people.length > 0 && (
              <span className="crw__avs">
                {people.slice(0, 3).map((p) => (
                  <Avatar key={p.name} name={p.name} tone={p.owner ? "owner" : "crew"} />
                ))}
              </span>
            )}
          </div>
          <LangToggle lang={lang} setLang={setLang} />
          <b>{title}</b>
          {people.length > 0 && <span className="crw__mut">{[...people.map((p) => firstName(p.name)), t.you].join(", ")}</span>}
        </div>

        <div
          ref={log}
          className="crw__log"
          role="log"
          aria-label={title}
          onScroll={(e) => {
            const el = e.currentTarget
            atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80
            if (atEnd.current && below) setBelow(false)
          }}
        >
          {!state.chat ? (
            <p className="crw__empty" role="status">
              {state.failed ? t.chatOffline : t.chatLoading}
            </p>
          ) : count === 0 ? (
            <p className="crw__empty">{t.chatEmpty}</p>
          ) : (
            <Bubbles {...{ t, lang, active, tasks, chat, newFrom: newFrom ?? 0 }} data={state.chat} waiting={state.waiting} onTask={onList} onZoom={show} />
          )}
          {!state.chat && state.waiting.map((m) => <Waiting key={m.id} m={m} t={t} lang={lang} chat={chat} onZoom={show} />)}
        </div>

        <div className="crw__cmp">
          {below && (
            <button type="button" className="crw__below" onClick={() => log.current && scrollToEnd(log.current)}>
              {t.newBelow} ↓
            </button>
          )}
          {first && (
            <button type="button" className="crw__btn" onClick={() => onList()}>
              {t.goToList}
            </button>
          )}
          <Composer {...{ t, lang, chat, about, photo, onAbout, onCamera, onDropPhoto }} onSend={send} />
        </div>
      </div>
      {zoom && (
        <button type="button" className="crw__zoom" aria-label={t.close} onClick={() => setZoom(null)}>
          <img src={zoom} alt={t.photo} />
        </button>
      )}
    </div>
  )
}

const calm = () => Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)").matches)
function scrollToEnd(el: HTMLElement) {
  el.scrollTo?.({ top: el.scrollHeight, behavior: calm() ? "auto" : "smooth" })
}

/** Tells the store how far down the other side's messages have been on the screen, with the page in front. */
function watchSeen(log: HTMLElement | null, seen: (at: number) => void) {
  if (!log) return
  const theirs = [...log.querySelectorAll<HTMLElement>("[data-at]")]
  if (theirs.length === 0) return
  if (typeof IntersectionObserver === "undefined") {
    seen(Number(theirs.at(-1)!.dataset.at))
    return
  }
  let furthest = 0
  const tell = () => {
    if (furthest > 0 && !document.hidden) seen(furthest)
  }
  const io = new IntersectionObserver(
    (entries) => {
      for (const e of entries) if (e.isIntersecting) furthest = Math.max(furthest, Number((e.target as HTMLElement).dataset.at))
      tell()
    },
    { root: log, threshold: 0.5 },
  )
  theirs.forEach((el) => io.observe(el))
  document.addEventListener("visibilitychange", tell)
  return () => {
    io.disconnect()
    document.removeEventListener("visibilitychange", tell)
  }
}

type BubblesProps = {
  t: Tx
  lang: Lang
  active: ActiveCheck
  tasks: ReturnType<typeof readTasks>
  chat: ChatStore
  newFrom: number
  data: CheckChat
  waiting: readonly WaitingMessage[]
  onTask: (id: string) => void
  onZoom: (url: string, was?: string) => void
}

function Bubbles({ t, lang, active, tasks, chat, newFrom, data, waiting, onTask, onZoom }: BubblesProps) {
  const { reads } = data
  const today = active.day
  const [all, setAll] = useState(false)
  const top = useRef<HTMLButtonElement>(null)
  const isNew = (m: CheckChatMessage) => m.fromOwner && m.at > newFrom
  const { list, earlier } = openOn(data.messages, today, (m) => isNew(m) && daysBack(m.day, today) <= NEW_FOR_DAYS)
  const messages = all ? list : list.slice(earlier)
  // A message for a later day stands last, and what is being sent now goes above it.
  const later = messages.findIndex((m) => m.day > today)
  const firstNew = messages.find(isNew)?.id
  const lastMine = messages.findLast((m) => m.mine)
  const readers = lastMine ? reads.filter((r) => !r.me && r.seenTo >= lastMine.at).sort((a, b) => Number(b.owner) - Number(a.owner)) : []
  const showEarlier = () => {
    const log = top.current?.closest<HTMLElement>(".crw__log")
    unfold(log, () => flushSync(() => setAll(true)), calm())
  }
  const row = (m: CheckChatMessage, n: number) => {
    const before = messages[n - 1]
    const after = messages[n + 1]
    const newDay = !before || before.day !== m.day
    const gap = newDay || m.at - before.at > GAP_MS
    const starts = gap || m.id === firstNew || before.by !== m.by || before.mine !== m.mine
    const ends = !after || after.by !== m.by || after.mine !== m.mine || after.at - m.at > GAP_MS || after.id === firstNew || after.day !== m.day
    return (
      <div key={m.id} className="crw__mg">
        {newDay && <DayHead>{dayName(m.day, today, t, lang)}</DayHead>}
        {gap && <p className="crw__day">{sentAt(m, lang === "es" ? "es-US" : "en-US")}</p>}
        {m.id === firstNew && <p className="crw__newline">{t.fresh}</p>}
        <div className={`crw__bw${m.mine ? " me" : ""}`} data-at={m.mine ? undefined : m.at}>
          {!m.mine && (ends ? <Avatar name={m.by} tone={m.fromOwner ? "owner" : "crew"} /> : <span className="crw__av blank" />)}
          <div className="in">
            {!m.mine && starts && <span className="nm">{m.by}</span>}
            <Bubble m={m} {...{ t, lang, active, tasks, chat, onTask, onZoom }} />
          </div>
        </div>
        {m === lastMine && waiting.length === 0 && (
          <p className="crw__st">{readers.length > 0 ? t.readBy(readers.map((r) => firstName(r.by)).join(", ")) : t.sent}</p>
        )}
      </div>
    )
  }
  const rows = messages.map(row)
  const split = later === -1 ? rows.length : later
  return (
    <>
      {earlier > 0 && !all && (
        <button ref={top} type="button" className="crw__earlier" onClick={showEarlier}>
          {t.earlier} ({earlier})
        </button>
      )}
      {rows.slice(0, split)}
      {messages.length === 0 && (
        <>
          <DayHead>{dayName(today, today, t, lang)}</DayHead>
          {waiting.length === 0 && <p className="crw__none">{t.chatEmptyToday}</p>}
        </>
      )}
      {waiting.map((m) => (
        <Waiting key={m.id} m={m} t={t} lang={lang} chat={chat} onZoom={onZoom} />
      ))}
      {rows.slice(split)}
    </>
  )
}

const DayHead = ({ children }: { children: string }) => <h3 className="crw__dayh">{children}</h3>

function Bubble({
  m,
  t,
  lang,
  active,
  tasks,
  chat,
  onTask,
  onZoom,
}: Pick<BubblesProps, "t" | "lang" | "active" | "tasks" | "chat" | "onTask" | "onZoom"> & { m: CheckChatMessage }) {
  const { text, translated } = messageText(m, lang)
  const taskId = m.extra ? m.id : m.item?.id
  return (
    <div className="crw__bub">
      {taskId && (
        <TaskCard
          id={taskId}
          title={m.extra ? text : localText(m.item!, lang)}
          extra={m.extra}
          photo={m.photoRequired}
          // An older message is about that day's list: tonight's tick says nothing about it.
          state={m.day === active.day ? tasks.of(taskId) : null}
          section={active.sections.find((s) => s.items.some((i) => i.id === taskId))}
          {...{ t, lang, onTask }}
        />
      )}
      {m.photo && <Photo id={m.id} t={t} chat={chat} onZoom={onZoom} />}
      {m.photoGone && <small className="crw__gone">{t.photoGone}</small>}
      {!m.extra && text && <span className="w">{text}</span>}
      {translated && m.lang && <small className="crw__tr">{t.translatedFrom[m.lang]}</small>}
    </div>
  )
}

/** The task a message is about. Tapping it goes to the task on the list. */
function TaskCard({
  id,
  title,
  extra,
  photo,
  state,
  section,
  t,
  lang,
  onTask,
}: {
  id: string
  title: string
  extra: boolean
  photo: boolean
  state: ReturnType<BubblesProps["tasks"]["of"]> | null
  section: { en: string; es: string | null } | undefined
  t: Tx
  lang: Lang
  onTask: (id: string) => void
}) {
  const done = Boolean(state?.done)
  const small =
    done && state?.mark?.done
      ? t.doneAt(state.mark.at, state.mark.by)
      : extra
        ? [t.extraTask, photo ? t.withPhotoWord : ""].filter(Boolean).join(", ")
        : section
          ? localText(section, lang)
          : ""
  return (
    <button type="button" className={`crw__ref${done ? " dn" : ""}`} disabled={!section} onClick={() => onTask(id)}>
      {state && section && <span className="box">{done ? <Icon name="tick" size={16} /> : photo ? <Icon name="camera" size={16} /> : null}</span>}
      <span>
        {title}
        {small && <small> {small}</small>}
      </span>
    </button>
  )
}

function Waiting({ m, t, lang, chat, onZoom }: { m: WaitingMessage; t: Tx; lang: Lang; chat: ChatStore; onZoom: (url: string, was?: string) => void }) {
  const refused = m.refused !== undefined
  return (
    <div className="crw__mg">
      <div className={`crw__bw me new${refused || m.tried ? " unsent" : ""}`}>
        <div className="in">
          <div className="crw__bub">
            {m.item && (
              <span className="crw__ref">
                <span>{localText(m.item, lang)}</span>
              </span>
            )}
            {m.photo && <Photo id={m.id} t={t} chat={chat} local={m.photo} onZoom={onZoom} />}
            {m.text && <span className="w">{m.text}</span>}
          </div>
        </div>
      </div>
      <p className={`crw__st${refused || m.tried ? " unsent" : ""}`} role={refused || m.tried ? "status" : undefined}>
        {refused ? t.refused(saidIn(m.refused ?? "", lang)) : m.tried ? t.notSent : t.sending}
        {refused && (
          <button type="button" onClick={() => chat.remove(m.id)}>
            {t.remove}
          </button>
        )}
      </p>
    </div>
  )
}

/** A fixed frame, so a photo arriving never moves the words under someone's eyes. */
function Photo({ id, t, chat, local, onZoom }: { id: string; t: Tx; chat: ChatStore; local?: Blob; onZoom: (url: string, was?: string) => void }) {
  const [url, setUrl] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    let off = false
    chat.photo(id, "thumb", local).then(
      (u) => !off && setUrl(u),
      () => !off && setFailed(true),
    )
    return () => {
      off = true
    }
  }, [chat, id, attempt, local])
  return (
    <button
      type="button"
      className="crw__pic"
      aria-label={failed ? t.photoFailed : t.openPhoto}
      onClick={() => {
        if (failed) {
          setFailed(false)
          setAttempt((n) => n + 1)
          return
        }
        if (!url) return
        onZoom(url)
        // The small copy fills the screen at once; the sharp one takes its place.
        if (!local) void chat.photo(id, "full").then((full) => onZoom(full, url), () => {})
      }}
    >
      {url ? <img src={url} alt={t.photo} /> : failed ? <span>{t.photoFailed}</span> : <Icon name="camera" />}
    </button>
  )
}

function Composer({
  t,
  lang,
  chat,
  about,
  photo,
  onAbout,
  onCamera,
  onDropPhoto,
  onSend,
}: Pick<Props, "t" | "lang" | "chat" | "about" | "photo" | "onAbout" | "onCamera" | "onDropPhoto"> & { onSend: (text: string) => void }) {
  const [text, setTyped] = useState(() => chat.draft)
  const setText = (s: string) => {
    setTyped(s)
    chat.keepDraft(s)
  }
  const box = useRef<HTMLTextAreaElement>(null)
  const ready = text.trim() !== "" || photo !== null

  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    el.style.height = "auto"
    el.style.height = `${el.scrollHeight + 2}px`
  }, [text])
  // Started from a task or with a photo: the next thing to do is type.
  const starting = about !== null || photo !== null
  useEffect(() => {
    if (starting) box.current?.focus({ preventScroll: true })
  }, [starting])

  const submit = (e?: FormEvent) => {
    e?.preventDefault()
    if (!ready) return
    onSend(text.trim())
    setText("")
  }
  return (
    <>
      {about && (
        <div className="crw__att">
          <span>
            {localText(about, lang)}
            <small>{t.aboutTask}</small>
          </span>
          <button type="button" aria-label={t.remove} onClick={() => onAbout(null)}>
            <Icon name="close" size={20} />
          </button>
        </div>
      )}
      {photo && (
        <div className="crw__att">
          <img src={photo.url} alt="" />
          <span>
            {t.photo}
            <small>{t.photoHelp}</small>
          </span>
          <button type="button" aria-label={t.remove} onClick={onDropPhoto}>
            <Icon name="close" size={20} />
          </button>
        </div>
      )}
      {text === "" && !photo && (
        <div className="crw__quick">
          {t.quick.map((q) => (
            <button key={q} type="button" onClick={() => onSend(q)}>
              {q}
            </button>
          ))}
          <button
            type="button"
            onClick={() => {
              setText(t.needMoreText)
              const el = box.current
              el?.focus()
              window.requestAnimationFrame(() => el?.setSelectionRange(el.value.length, el.value.length))
            }}
          >
            {t.needMore}
          </button>
        </div>
      )}
      <form onSubmit={submit}>
        <button type="button" className="ic" aria-label={t.addPhotoMessage} onClick={onCamera}>
          <Icon name="camera" />
        </button>
        <textarea
          ref={box}
          rows={1}
          value={text}
          maxLength={MAX_MESSAGE_CHARS}
          placeholder={t.message}
          aria-label={t.message}
          enterKeyHint="send"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return
            e.preventDefault()
            submit()
          }}
        />
        {/* Pressing it must not take focus from the box, or the keyboard drops after every message. */}
        <button type="submit" className="ic go" aria-label={t.send} disabled={!ready} onPointerDown={(e) => e.preventDefault()}>
          <Icon name="up" />
        </button>
      </form>
    </>
  )
}
