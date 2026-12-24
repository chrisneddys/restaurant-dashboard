import dynamic from "next/dynamic"
import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react"
import type { ActiveCheck, CrewItem, CrewView } from "@/lib/checks/crew"
import { stepMarkId } from "@/lib/checks/help"
import { othersMessages, type ChatStore, type MessageItem } from "./chat-store"
import { useClock, type CrewClock } from "./crew-clock"
import type { Receipt } from "./crew-done"
import { CLOSING_SOON_MS, CrewList, nextOpenTask, type Goto } from "./crew-list"
import { compress, hasLiveCamera } from "./crew-photo"
import type { Who } from "./crew-pin"
import type { RowAction } from "./crew-row"
import type { Lang, Tx } from "./crew-strings"
import { localText, readTasks, stepsOf } from "./crew-bits"
import { NO_CONNECTION, othersWaiting, TickQueue } from "./tick-queue"

/** Loaded on the first tap of a How button, so the drawer and carousel are not in the page's first load. */
/** How long Submit waits for a message still on its way. */
const MESSAGE_WAIT_MS = 2_500

const loadHow = () => import("./how-sheet")
const HowSheet = dynamic(loadHow, { ssr: false })
/** The small sheets: also drawers, loaded the same way and fetched once the page is up. */
const loadSheets = () => import("./crew-sheets")
const TaskMenu = dynamic(() => loadSheets().then((m) => m.TaskMenu), { ssr: false })
const PageMenu = dynamic(() => loadSheets().then((m) => m.PageMenu), { ssr: false })
const PhotoSheet = dynamic(() => loadSheets().then((m) => m.PhotoSheet), { ssr: false })
const DoneSheet = dynamic(() => loadSheets().then((m) => m.DoneSheet), { ssr: false })
const FlagSheet = dynamic(() => loadSheets().then((m) => m.FlagSheet), { ssr: false })
const CameraSheet = dynamic(() => loadSheets().then((m) => m.CameraSheet), { ssr: false })
const loadChat = () => import("./crew-chat")
const CrewChat = dynamic(loadChat, { ssr: false })
/**
 * Whether the conversation's code is on the phone. Asked before it opens: it
 * covers the list, so opening it without its code would leave nothing to tap.
 */
export const chatReady = () => loadChat().then(
  () => true,
  () => false,
)

/** Fetches everything the list opens, so it all still works in a back room with no signal. */
export function warmSheets() {
  for (const load of [loadSheets, loadChat, loadHow]) void load().catch(() => {})
}

/** What the camera is open for: a task's photo, or one for a message. */
type Shot = { item: CrewItem | null }

/** The signed-in part: the list, the conversation over it, and the sheets both open. */
export function CrewWork({
  code,
  t,
  lang,
  setLang,
  store,
  active,
  who,
  chat,
  chatFirst,
  clock,
  onView,
  onDone,
  onSignedOut,
}: {
  code: string
  t: Tx
  lang: Lang
  setLang: (l: Lang) => void
  store: string
  active: ActiveCheck
  who: Who
  chat: ChatStore
  /** The owner wrote something this person has not read: that opens before the list. */
  chatFirst: boolean
  clock: CrewClock
  onView: (v: CrewView) => void
  onDone: (r: Receipt) => void
  onSignedOut: () => void
}) {
  const [queue] = useState(() => new TickQueue(code, active, who))
  const ticks = useSyncExternalStore(queue.subscribe, queue.read, queue.read)
  const talk = useSyncExternalStore(chat.subscribe, chat.read, chat.read)
  const [left] = useState(() => othersWaiting(code, active, who.name))
  const [leftMessages] = useState(() => othersMessages(code, active.kind, who.name))
  const tasks = readTasks(active, ticks.pending)

  const canSubmitNow = useClock(clock, (now) => now >= active.submitFrom && now <= active.closesAt)
  const canSubmit = active.practice || canSubmitNow
  const lastMinutes = useClock(clock, (now) => active.closesAt > now && active.closesAt - now <= CLOSING_SOON_MS)
  const closing = !active.practice && lastMinutes

  const [tab, setTab] = useState(() => (active.sections.find((s) => tasks.left.get(s.id)) ?? active.sections[0])?.id ?? "")
  const [back, setBack] = useState(false)
  const [goto, setGoto] = useState<Goto | null>(null)
  const [stepsOpen, setStepsOpen] = useState<Record<string, boolean>>({})
  const [sending, setSending] = useState(false)
  /** Photos taken on this phone, shown on their rows until the page closes. */
  const [thumbs, setThumbs] = useState<Record<string, string>>({})
  const [talking, setTalking] = useState<"first" | "open" | null>(chatFirst ? "first" : null)
  /** The task a new message is about, and the photo on it. */
  const [about, setAbout] = useState<MessageItem | null>(null)
  const [attached, setAttached] = useState<{ blob: Blob; url: string } | null>(null)

  /** The ⋯ menu on a task not done yet. */
  const [menuFor, setMenuFor] = useState<CrewItem | null>(null)
  const [pageMenu, setPageMenu] = useState(false)
  const [flagFor, setFlagFor] = useState<CrewItem | null>(null)
  /** A done task or a ticked step someone tapped: undo is a second, deliberate tap. */
  const [doneFor, setDoneFor] = useState<{ id: string; title: string; item: CrewItem | null } | null>(null)
  /** The task whose how-to is open. Kept apart from `howOpen` so the sheet slides out with its content still in it. */
  const [howFor, setHowFor] = useState<CrewItem | null>(null)
  const [howOpen, setHowOpen] = useState(false)
  /** What the live camera is open for, and the photo it took. */
  const [shootFor, setShootFor] = useState<Shot | null>(null)
  const [photoFor, setPhotoFor] = useState<(Shot & { blob: Blob; url: string }) | null>(null)
  /** Every photo address handed out here, given back when this person signs out. */
  const urls = useRef<string[]>([])
  useEffect(() => {
    const made = urls.current
    return () => made.forEach((u) => URL.revokeObjectURL(u))
  }, [])
  const camera = useRef<HTMLInputElement>(null)
  const cameraFor = useRef<Shot | null>(null)

  const signedOut = useEffectEvent(onSignedOut)
  const newView = useEffectEvent(onView)
  useEffect(() => queue.connect({ onView: (v) => newView(v), onSignedOut: () => signedOut() }), [queue])
  const timedOut = useEffectEvent(() => {
    queue.setError(t.pinTimedOut)
    queue.signOutSoon()
  })
  useEffect(() => chat.whenSignedOut(() => timedOut()), [chat, queue])
  const { mark } = active.chat
  useEffect(() => void chat.sync(mark), [chat, mark])

  // One buzz when the last 15 minutes start, on phones that can.
  const hurry = closing && tasks.open > 0
  const buzzed = useRef(false)
  useEffect(() => {
    if (!hurry || buzzed.current) return
    buzzed.current = true
    buzz([200, 100, 200])
  }, [hurry])

  // Someone else undid the task while its sheet was open: nothing left to keep.
  const doneState = doneFor ? tasks.of(doneFor.id) : null
  if (doneFor && !doneState?.mark?.done) setDoneFor(null)

  const showTab = (id: string) => {
    const at = (x: string) => active.sections.findIndex((s) => s.id === x)
    setBack(at(id) < at(tab))
    setTab(id)
    // A section starts at its top. Instant: the slide is the movement.
    if (id !== tab) window.scrollTo?.({ top: 0, behavior: "instant" })
  }
  const jump = (id: string) => {
    const section = active.sections.find((s) => s.items.some((i) => i.id === id))
    if (!section) return
    if (section.id !== tab) showTab(section.id)
    setGoto((g) => ({ id, n: (g?.n ?? 0) + 1 }))
  }

  const shotTaken = (shot: Shot, blob: Blob) => {
    const url = URL.createObjectURL(blob)
    urls.current.push(url)
    setPhotoFor({ ...shot, blob, url })
  }
  const openChat = () =>
    void chatReady().then((ready) => {
      if (ready) setTalking("open")
      else queue.setError(NO_CONNECTION)
    })
  const openCamera = (shot: Shot) => {
    if (hasLiveCamera()) {
      setShootFor(shot)
      return
    }
    cameraFor.current = shot
    camera.current?.click()
  }
  const tick = (id: string) => {
    buzz(12)
    void queue.send(id, { done: true })
  }
  const tap = (item: CrewItem) => {
    const s = tasks.of(item.id)
    if (s.done) {
      // Never untick on one tap: another person's phone may have just ticked
      // it. Show who did it; undo is a separate button.
      if (!s.waiting) setDoneFor({ id: item.id, title: localText(item, lang), item })
      return
    }
    // A task with steps is done by ticking its steps: the box opens them,
    // until every step is ticked (then a photo task opens its camera).
    const steps = stepsOf(item, tasks.of)
    if (steps && steps.done < steps.total) setStepsOpen((o) => ({ ...o, [item.id]: !o[item.id] }))
    else if (item.photoRequired) openCamera({ item })
    else tick(item.id)
  }
  const tapStep = (item: CrewItem, k: number, text: string) => {
    const id = stepMarkId(item.id, k)
    const s = tasks.of(id)
    if (!s.done) tick(id)
    // Same rule as a task: it may be a coworker's, so one tap never clears it.
    else if (!s.waiting) setDoneFor({ id, title: text, item: null })
  }
  const tell = (item: CrewItem) => {
    setAbout({ id: item.id, en: item.en, es: item.es })
    openChat()
  }
  const onAct = (what: RowAction, item: CrewItem) => {
    if (what === "tap") tap(item)
    else if (what === "more") setMenuFor(item)
    else if (what === "reply") tell(item)
    else {
      setHowFor(item)
      setHowOpen(true)
    }
  }
  // The rows keep one handler for good, so a tick redraws its row and not all of them.
  const latest = useRef(onAct)
  useLayoutEffect(() => {
    latest.current = onAct
  })
  const act = useCallback((what: RowAction, item: CrewItem) => latest.current(what, item), [])

  const takePhoto = (p: Shot & { blob: Blob; url: string }) => {
    if (!p.item) {
      setAttached({ blob: p.blob, url: p.url })
      return
    }
    const { id } = p.item
    setThumbs((all) => ({ ...all, [id]: p.url }))
    buzz(12)
    void queue.send(id, { done: true, photo: p.blob })
  }

  const submit = async () => {
    setSending(true)
    queue.setError("")
    // Twice: the first may be a flush already running that started before the last tap.
    await queue.flush()
    await queue.flush()
    // A message gets a moment to go first, but never holds the check back: it carries on from the next screen.
    await Promise.race([chat.flush(), new Promise((r) => window.setTimeout(r, MESSAGE_WAIT_MS))])
    if (queue.read().queued === 0) {
      try {
        const res = await fetch(`/api/checks/${encodeURIComponent(code)}/submit`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ pass: who.pass }),
        })
        const body = (await res.json().catch(() => ({}))) as { error?: string; view?: CrewView; receipt?: Receipt }
        if (res.ok && body.receipt) onDone(body.receipt)
        else {
          if (body.view) onView(body.view)
          queue.setError(body.error ?? NO_CONNECTION)
          if (res.status === 401) queue.signOutSoon()
        }
      } catch {
        queue.setError(NO_CONNECTION)
      }
    }
    setSending(false)
  }

  const closeAt = new Date(active.closesAt)
    .toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: "America/Los_Angeles" })
    .toLowerCase()
  const others = active.people.filter((p) => p !== who.name)

  return (
    <>
      <div className="crw__list" data-under={talking ? "" : undefined} inert={talking !== null}>
        <CrewList
          {...{ active, tasks, ticks, who, t, lang, clock, tab, back, goto, stepsOpen, thumbs, left, leftMessages, canSubmit, closing, sending, act }}
          chat={talk.chat}
          unread={talk.unread}
          onTab={showTab}
          onStep={tapStep}
          onMenu={() => setPageMenu(true)}
          onNext={() => {
            const id = nextOpenTask(active, tab, (x) => tasks.of(x).done, goto?.id ?? null)
            if (id) jump(id)
          }}
          onChat={openChat}
          onSubmit={submit}
          onClearError={() => queue.setError("")}
        />
      </div>

      {talking && (
        <CrewChat
          {...{ t, lang, setLang, store, active, tasks, chat, about }}
          state={talk}
          now={clock.now}
          first={talking === "first"}
          photo={attached}
          onAbout={setAbout}
          onCamera={() => openCamera({ item: null })}
          onDropPhoto={() => setAttached(null)}
          onList={(id) => {
            setTalking(null)
            setAbout(null)
            if (id) jump(id)
          }}
        />
      )}

      <input
        ref={camera}
        type="file"
        accept="image/*"
        capture="environment"
        hidden
        onChange={async (e) => {
          const file = e.target.files?.[0]
          e.target.value = ""
          const shot = cameraFor.current
          if (!file || !shot) return
          shotTaken(shot, await compress(file))
        }}
      />
      {menuFor && (
        <TaskMenu
          key={menuFor.id}
          t={t}
          title={localText(menuFor, lang)}
          photo={menuFor.photoRequired}
          onNote={() => setFlagFor(menuFor)}
          onPhoto={() => openCamera({ item: menuFor })}
          onTell={() => tell(menuFor)}
          onClosed={() => setMenuFor((m) => (m === menuFor ? null : m))}
        />
      )}
      {pageMenu && (
        <PageMenu
          {...{ t, lang, setLang, code }}
          hi={who.firstName}
          lines={[others.length > 0 ? t.alsoOn(others.join(", ")) : "", active.practice ? "" : t.closesAt(closeAt)].filter(Boolean).join(" ")}
          onSignOut={onSignedOut}
          onClosed={() => setPageMenu(false)}
        />
      )}
      {howFor?.help && (
        <HowSheet
          t={t}
          open={howOpen}
          onOpenChange={setHowOpen}
          code={code}
          title={localText(howFor, lang)}
          steps={howFor.help.ticks ? [] : lang === "es" && howFor.help.es.length > 0 ? howFor.help.es : howFor.help.en}
          photos={howFor.help.photos}
          done={tasks.of(howFor.id).done}
          photoTask={howFor.photoRequired}
          onAct={() => {
            setHowOpen(false)
            tap(howFor)
          }}
        />
      )}
      {/* Rises once the sheet that opened it has slid away, so two drawers never overlap. */}
      {shootFor && !menuFor && !photoFor && !doneFor && !howOpen && (
        <CameraSheet
          key={shootFor.item?.id ?? "message"}
          t={t}
          title={shootFor.item ? localText(shootFor.item, lang) : t.messagePhoto}
          onShot={(blob) => {
            setShootFor(null)
            shotTaken(shootFor, blob)
          }}
          onClosed={() => setShootFor((s) => (s === shootFor ? null : s))}
        />
      )}
      {photoFor && (
        <PhotoSheet
          key={photoFor.url}
          t={t}
          title={photoFor.item ? localText(photoFor.item, lang) : t.messagePhoto}
          use={photoFor.item ? t.photoUse : t.photoSend}
          url={photoFor.url}
          onRetake={() => openCamera({ item: photoFor.item })}
          onUse={() => takePhoto(photoFor)}
          onClosed={() => {
            // A retake may already have put the next photo here.
            setPhotoFor((p) => (p === photoFor ? null : p))
          }}
        />
      )}
      {flagFor && (
        <FlagSheet
          key={flagFor.id}
          t={t}
          onSave={(note) => void queue.send(flagFor.id, { done: true, note })}
          onClosed={() => setFlagFor((f) => (f === flagFor ? null : f))}
        />
      )}
      {doneFor && doneState?.mark?.done && (
        <DoneSheet
          key={doneFor.id}
          t={t}
          title={doneFor.title}
          mark={doneState.mark}
          mine={doneState.mark.by === who.name}
          thumb={thumbs[doneFor.id]}
          onPhoto={doneFor.item?.photoRequired && !doneState.mark.hasPhoto ? () => openCamera({ item: doneFor.item }) : undefined}
          onUndo={() => void queue.send(doneFor.id, { done: false, seen: doneState.mark!.markId })}
          onClosed={() => setDoneFor((d) => (d === doneFor ? null : d))}
        />
      )}
    </>
  )
}

function buzz(pattern: number | number[]) {
  try {
    navigator.vibrate?.(pattern)
  } catch {}
}
