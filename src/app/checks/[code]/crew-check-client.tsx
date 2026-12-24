"use client"

import { Fragment, useCallback, useEffect, useEffectEvent, useRef, useState, type FormEvent } from "react"
import { deletePhoto, loadPhotos, savePhoto } from "./offline-photos"
import { IDLE_AFTER_MS, nextPollDelay } from "./poll-delay"
import { toJpeg } from "./jpeg"
import type { ActiveCheck, CrewItem, CrewMarkState, CrewView } from "@/lib/checks/crew"
import { shortStoreName } from "@/lib/checks/names"
import { crewHelpPhotoUrl, stepMarkId, tickLinesFor, tickSteps } from "@/lib/checks/help"
import dynamic from "next/dynamic"

/** Loaded on the first tap of a How button, so the drawer and carousel are not in the page's first load. */
const loadHow = () => import("./how-sheet")
const HowSheet = dynamic(loadHow, { ssr: false })
/** The ⋯ menu, photo, done and note sheets: also drawers, loaded the same way and fetched once the page is up. */
const loadSheets = () => import("./crew-sheets")
const TaskMenu = dynamic(() => loadSheets().then((m) => m.TaskMenu), { ssr: false })
const PhotoSheet = dynamic(() => loadSheets().then((m) => m.PhotoSheet), { ssr: false })
const DoneSheet = dynamic(() => loadSheets().then((m) => m.DoneSheet), { ssr: false })
const FlagSheet = dynamic(() => loadSheets().then((m) => m.FlagSheet), { ssr: false })
const CameraSheet = dynamic(() => loadSheets().then((m) => m.CameraSheet), { ssr: false })

/**
 * The crew flow, one job per screen: store page -> PIN -> shared checklist ->
 * done. Built for wet or gloved hands: rows 60px tall, keys 64px, and the
 * bottom button always says what is missing.
 *
 * The checklist is one shared form per check per day. Every tap is saved on
 * the server straight away with the person's name and the time, and every
 * phone on the check refreshes every few seconds, so two people can split a
 * list without redoing each other's tasks. Crew can open the list as soon as
 * the check opens; Submit unlocks only inside its window.
 */

type Lang = "en" | "es"
type Who = { pass: string; name: string; firstName: string; startedAt: number; kind?: string }
type Receipt = {
  store: string
  check: { en: string; es: string }
  day: string
  at: string
  by: string
  late: number
  dueLabel: string
  flagged: number
  tasks: number
  photos: number
  people: string[]
  next: CrewView["next"]
  /** Practice while checks are paused: nothing was saved or sent. */
  practice?: boolean
}
type Screen = "home" | "pin" | "list" | "done"


export const T = {
  en: {
    openUntil: (from: string, to: string) => `Open · submit ${from} – ${to}`,
    submitNow: (to: string, left: string) => `Submit now · closes ${to} · ${left} left`,
    opensAt: (t: string) => `Opens at ${t}`,
    sentBy: (at: string, who: string) => `Sent ${at} by ${who}`,
    missed: "Missed",
    closedItself: (at: string, a: number, b: number) =>
      a === b ? `Closed ${at} · all ${b} tasks done` : a === 0 ? `Closed ${at} · nothing was ticked` : `Closed ${at} · ${a} of ${b} done, ${b - a} missed`,
    timeLeft: (left: string) => `${left} left`,
    closesAt: (at: string) => `Closes by itself at ${at}`,
    menu: "Menu",
    jumpTo: "Jump to",
    closedNow: "Closed",
    off: "Switched off",
    progress: (a: number, b: number) => `${a} of ${b} tasks done`,
    noneOpen: "No check is open right now",
    nextOpens: (c: string, t: string) => `${c} opens at ${t}.`,
    allDone: "Every check is done for today.",
    closedToday: "No checks today. The store is marked closed.",
    pickHelp: "Tap the check you're doing. Enter your PIN once, then every tick saves on its own.",
    enterPin: "Enter your PIN",
    pinHelp: "4 digits. Your manager sent it to you.",
    forgot: "Forgot?",
    forgotTitle: "Forgot your PIN?",
    forgotLead: "Type the phone number Harri has for you. We'll email your PIN to you.",
    phoneLabel: "Phone number",
    sendPin: "Email my PIN",
    sentTitle: "Check your email",
    sentLead: (e: string) => `We sent your PIN to ${e}. It can take a minute. Look in spam too.`,
    backToPin: "Back to PIN",
    forgotErr: {
      format: "Type all 10 digits of your phone number.",
      nomatch: "That number isn't on file here. Type the number Harri has for you.",
      locked: "Too many tries today. Ask your manager for your PIN.",
      noemail: "There's no email on file for you. Ask your manager for your PIN.",
      sent: "We already sent it 3 times today. Check your email, or ask your manager.",
      send: "We couldn't send the email. Ask your manager for your PIN.",
      gone: "This QR code is no longer in use.",
    } as Record<string, string>,
    del: "Delete",
    checking: "Checking…",
    hi: (n: string) => `Hi ${n}`,
    doneOf: (a: number, b: number) => `${a} of ${b} done`,
    alsoOn: (names: string) => `Also on it: ${names}`,
    more: (task: string) => `More for ${task}`,
    doneWithNote: "Done, with a note",
    takePhoto: "Take the photo",
    how: "How",
    howFor: (task: string) => `How to: ${task}`,
    howTitle: "How to do it",
    refPhoto: "Reference photo",
    photoOf: (n: number, of: number) => `Photo ${n} of ${of}`,
    prevPhoto: "Previous photo",
    nextPhoto: "Next photo",
    howTick: "Done, tick it",
    stepsLine: (n: number, done: number) => `${n} steps · ${done} done`,
    showSteps: (n: number) => `Show the ${n} steps`,
    hideSteps: "Hide the steps",
    stepsHelp: "Tick each step. The task ticks itself after the last one.",
    stepsPhoto: "Every step done. Take the photo to finish.",
    close: "Close",
    closingSoon: (left: string) => `${left} left. Anything not ticked when it closes counts as missed.`,
    leftBy: (n: number, name: string) => `${n} tick${n === 1 ? "" : "s"} from ${name} not sent yet. ${name} needs to enter their PIN on this phone.`,
    queued: (n: number) => `No signal. ${n} tick${n === 1 ? "" : "s"} kept on this phone, sending when it's back.`,
    redo: (note: string) => `Sent back · ${note.replace(/^Redo:?\s*/i, "")}`,
    sectionLeft: (n: number) => (n === 0 ? "Done" : `${n} left`),
    photoRequired: "Photo required · tap to open camera",
    stamp: (at: string, by: string, photo: boolean) => `${at} · ${by}${photo ? " · photo" : ""}`,
    allTasksDone: "All tasks done.",
    comeBack: (from: string, to: string) => `Come back between ${from} and ${to} to submit.`,
    tapSubmit: "Tap Submit below.",
    undoHelp: "Tap a done task to see who did it. Undo is in there, so nobody undoes a task by accident.",
    doneSheetTitle: "Already done",
    doneByAt: (by: string, at: string) => `Done by ${by} at ${at}`,
    doneByYou: (at: string) => `You did this at ${at}`,
    withPhoto: "Photo saved with it.",
    keepDone: "Keep it done",
    addPhoto: "Add the photo",
    undoMine: "Undo, it's not done",
    undoTheirs: (by: string) => `Undo ${by}'s tick`,
    undoWarn: "Only undo if the task really needs doing again.",
    problem: "Problem?",
    needsAttention: "Needs attention",
    flagTitle: "What's wrong?",
    flagHelp: "It counts as done and your manager sees the note.",
    flagChips: ["Out of supplies", "Broken", "Ran out of time", "Not needed today"],
    saveFlag: "Save note",
    removeFlag: "Remove note",
    cancel: "Cancel",
    submitOpens: (t: string) => `Submit opens at ${t}`,
    left: (n: number, p: number) =>
      [n > 0 ? `${n} task${n === 1 ? "" : "s"} left` : "", p > 0 ? `${p} photo${p === 1 ? "" : "s"} left` : ""].filter(Boolean).join(" · "),
    submitCheck: (c: string) => `Submit ${c} check`,
    sending: "Sending…",
    photoTitle: "Check your photo",
    photoUse: "Looks good, mark done",
    retake: "Retake",
    uploading: "Saving photo…",
    cameraTitle: "Take the photo",
    shutter: "Take photo",
    cameraStarting: "Opening the camera…",
    cameraBlocked: "The camera is blocked. Allow the camera for this page in your phone's settings, then tap Try again.",
    cameraNone: "No camera found. Open this page on your phone.",
    tryAgain: "Try again",
    doneTitle: (c: string) => `${c} check sent`,
    thanks: (n: string) => `Thanks, ${n}. It's saved and locked.`,
    store: "Tasks",
    submitted: "Submitted",
    doneBy: "Done by",
    tasks: (n: number, p: number) => `${n} tasks · ${p} photo${p === 1 ? "" : "s"}`,
    nextCheck: "Next check",
    backHome: "Done",
    signsOut: (s: number) => `Signs you out in ${s} s`,
    notYou: "Not you? Sign out",
    offline: "No connection. Try again.",
    closedWhile: "This check just closed or was submitted.",
    practiceTitle: "Practice mode",
    practiceHelp: "Your manager paused checks while you learn. Practice the open check as many times as you like. Nothing is saved or counted.",
    practiceOpen: "Open for practice",
    practiceFrom: (t: string) => `Practice from ${t}`,
    practiceSubmit: (c: string) => `Finish ${c} practice`,
    practiceDoneTitle: (c: string) => `${c} practice done`,
    practiceThanks: (n: string) => `Nice work, ${n}. Nothing was saved, and the list is clear for the next person.`,
  },
  es: {
    openUntil: (from: string, to: string) => `Abierta · se envía de ${from} a ${to}`,
    submitNow: (to: string, left: string) => `Envíala ya · cierra ${to} · quedan ${left}`,
    opensAt: (t: string) => `Abre a las ${t}`,
    sentBy: (at: string, who: string) => `Enviada ${at} por ${who}`,
    missed: "No se hizo",
    closedItself: (at: string, a: number, b: number) =>
      a === b ? `Cerrada ${at} · las ${b} tareas hechas` : a === 0 ? `Cerrada ${at} · no se marcó nada` : `Cerrada ${at} · ${a} de ${b} hechas, faltaron ${b - a}`,
    timeLeft: (left: string) => `Quedan ${left}`,
    closesAt: (at: string) => `Se cierra sola a las ${at}`,
    menu: "Menú",
    jumpTo: "Ir a",
    closedNow: "Cerrada",
    off: "Apagada",
    progress: (a: number, b: number) => `${a} de ${b} tareas hechas`,
    noneOpen: "No hay ninguna revisión abierta ahora",
    nextOpens: (c: string, t: string) => `${c} abre a las ${t}.`,
    allDone: "Todas las revisiones de hoy están hechas.",
    closedToday: "No hay revisiones hoy. La tienda está marcada como cerrada.",
    pickHelp: "Toca la revisión que vas a hacer. Escribe tu PIN una vez y cada marca se guarda sola.",
    enterPin: "Escribe tu PIN",
    pinHelp: "4 dígitos. Tu gerente te lo envió.",
    forgot: "¿Lo olvidaste?",
    forgotTitle: "¿Olvidaste tu PIN?",
    forgotLead: "Escribe el número de teléfono que Harri tiene para ti. Te enviaremos tu PIN por correo.",
    phoneLabel: "Teléfono",
    sendPin: "Enviar mi PIN",
    sentTitle: "Revisa tu correo",
    sentLead: (e: string) => `Enviamos tu PIN a ${e}. Puede tardar un minuto. Revisa también spam.`,
    backToPin: "Volver al PIN",
    forgotErr: {
      format: "Escribe los 10 dígitos de tu teléfono.",
      nomatch: "Ese número no está registrado aquí. Escribe el número que Harri tiene para ti.",
      locked: "Demasiados intentos hoy. Pídele tu PIN a tu gerente.",
      noemail: "No tenemos tu correo. Pídele tu PIN a tu gerente.",
      sent: "Ya lo enviamos 3 veces hoy. Revisa tu correo o pregúntale a tu gerente.",
      send: "No pudimos enviar el correo. Pídele tu PIN a tu gerente.",
      gone: "Este código QR ya no se usa.",
    } as Record<string, string>,
    del: "Borrar",
    checking: "Revisando…",
    hi: (n: string) => `Hola ${n}`,
    doneOf: (a: number, b: number) => `${a} de ${b} hechas`,
    alsoOn: (names: string) => `También aquí: ${names}`,
    more: (task: string) => `Más para ${task}`,
    doneWithNote: "Hecha, con una nota",
    takePhoto: "Tomar la foto",
    how: "Cómo",
    howFor: (task: string) => `Cómo: ${task}`,
    howTitle: "Cómo hacerlo",
    refPhoto: "Foto de referencia",
    photoOf: (n: number, of: number) => `Foto ${n} de ${of}`,
    prevPhoto: "Foto anterior",
    nextPhoto: "Foto siguiente",
    howTick: "Listo, marcarla",
    stepsLine: (n: number, done: number) => `${n} pasos · ${done} hechos`,
    showSteps: (n: number) => `Ver los ${n} pasos`,
    hideSteps: "Ocultar los pasos",
    stepsHelp: "Marca cada paso. La tarea se marca sola después del último.",
    stepsPhoto: "Todos los pasos hechos. Toma la foto para terminar.",
    close: "Cerrar",
    closingSoon: (left: string) => `Quedan ${left}. Lo que no esté marcado al cerrar cuenta como no hecho.`,
    leftBy: (n: number, name: string) => `${n} marca${n === 1 ? "" : "s"} de ${name} sin enviar. ${name} tiene que poner su PIN en este teléfono.`,
    queued: (n: number) => `Sin señal. ${n} marca${n === 1 ? "" : "s"} guardada${n === 1 ? "" : "s"} en este teléfono; se envían al volver la señal.`,
    redo: (note: string) => `Devuelta · ${note.replace(/^Redo:?\s*/i, "")}`,
    sectionLeft: (n: number) => (n === 0 ? "Hecha" : `Faltan ${n}`),
    photoRequired: "Foto obligatoria · toca para abrir la cámara",
    stamp: (at: string, by: string, photo: boolean) => `${at} · ${by}${photo ? " · foto" : ""}`,
    allTasksDone: "Todas las tareas están hechas.",
    comeBack: (from: string, to: string) => `Vuelve entre ${from} y ${to} para enviarla.`,
    tapSubmit: "Toca Enviar abajo.",
    undoHelp: "Toca una tarea hecha para ver quién la hizo. Ahí puedes deshacerla, así nadie la quita por error.",
    doneSheetTitle: "Ya está hecha",
    doneByAt: (by: string, at: string) => `La hizo ${by} a las ${at}`,
    doneByYou: (at: string) => `La hiciste tú a las ${at}`,
    withPhoto: "Tiene foto guardada.",
    keepDone: "Dejarla hecha",
    addPhoto: "Agregar la foto",
    undoMine: "Deshacer, no está hecha",
    undoTheirs: (by: string) => `Deshacer la marca de ${by}`,
    undoWarn: "Deshazla solo si de verdad hay que hacerla otra vez.",
    problem: "¿Problema?",
    needsAttention: "Necesita atención",
    flagTitle: "¿Qué pasa?",
    flagHelp: "Cuenta como hecha y tu gerente ve la nota.",
    flagChips: ["Faltan productos", "Roto", "No hubo tiempo", "No hace falta hoy"],
    saveFlag: "Guardar nota",
    removeFlag: "Quitar nota",
    cancel: "Cancelar",
    submitOpens: (t: string) => `Se puede enviar desde las ${t}`,
    left: (n: number, p: number) =>
      [n > 0 ? `Falta${n === 1 ? "" : "n"} ${n} tarea${n === 1 ? "" : "s"}` : "", p > 0 ? `${p} foto${p === 1 ? "" : "s"}` : ""].filter(Boolean).join(" · "),
    submitCheck: (c: string) => `Enviar revisión de ${c.toLowerCase()}`,
    sending: "Enviando…",
    photoTitle: "Revisa tu foto",
    photoUse: "Se ve bien, marcar hecha",
    retake: "Repetir",
    uploading: "Guardando foto…",
    cameraTitle: "Toma la foto",
    shutter: "Tomar foto",
    cameraStarting: "Abriendo la cámara…",
    cameraBlocked: "La cámara está bloqueada. Permite la cámara para esta página en los ajustes del teléfono y toca Intentar otra vez.",
    cameraNone: "No se encontró cámara. Abre esta página en tu teléfono.",
    tryAgain: "Intentar otra vez",
    doneTitle: (c: string) => `Revisión de ${c.toLowerCase()} enviada`,
    thanks: (n: string) => `Gracias, ${n}. Quedó guardada y cerrada.`,
    store: "Tareas",
    submitted: "Enviada",
    doneBy: "Hecha por",
    tasks: (n: number, p: number) => `${n} tareas · ${p} foto${p === 1 ? "" : "s"}`,
    nextCheck: "Siguiente revisión",
    backHome: "Listo",
    signsOut: (s: number) => `Se cierra tu sesión en ${s} s`,
    notYou: "¿No eres tú? Salir",
    offline: "Sin conexión. Inténtalo otra vez.",
    closedWhile: "Esta revisión se acaba de cerrar o enviar.",
    practiceTitle: "Modo de práctica",
    practiceHelp: "Tu gerente pausó las revisiones mientras aprendes. Practica la revisión abierta las veces que quieras. No se guarda ni cuenta nada.",
    practiceOpen: "Abierta para practicar",
    practiceFrom: (t: string) => `Práctica desde las ${t}`,
    practiceSubmit: (c: string) => `Terminar práctica de ${c.toLowerCase()}`,
    practiceDoneTitle: (c: string) => `Práctica de ${c.toLowerCase()} terminada`,
    practiceThanks: (n: string) => `Buen trabajo, ${n}. No se guardó nada y la lista quedó limpia para la siguiente persona.`,
  },
}
export type Tx = (typeof T)["en"]

function readLang(): Lang {
  try {
    const saved = localStorage.getItem("checks.lang")
    if (saved === "en" || saved === "es") return saved
  } catch {}
  return typeof navigator !== "undefined" && navigator.language?.toLowerCase().startsWith("es") ? "es" : "en"
}

function durationLabel(ms: number): string {
  const total = Math.max(0, Math.round(ms / 60_000))
  const h = Math.floor(total / 60)
  const m = total % 60
  if (h === 0) return `${m} min`
  return m === 0 ? `${h} hr` : `${h} hr ${m} min`
}

/** "2h 43m", for the top bar where every character counts. */
function shortDuration(ms: number): string {
  const total = Math.max(0, Math.round(ms / 60_000))
  const h = Math.floor(total / 60)
  const m = total % 60
  if (h === 0) return `${m}m`
  return m === 0 ? `${h}h` : `${h}h ${m}m`
}

function useClock(serverNow: number): number {
  const offset = useRef(serverNow - Date.now())
  const [now, setNow] = useState(serverNow)
  useEffect(() => {
    const tick = () => setNow(Date.now() + offset.current)
    const id = window.setInterval(tick, 15_000)
    return () => window.clearInterval(id)
  }, [])
  return now
}

/** Shrinks a camera photo to at most 1600px on its long edge, as JPEG. */
async function compress(file: File): Promise<Blob> {
  try {
    const bmp = await createImageBitmap(file)
    const blob = await toJpeg(bmp, bmp.width, bmp.height)
    if (blob) return blob
  } catch {}
  return file
}

/**
 * Task photos come from a live camera view inside the page (`CameraSheet`),
 * so there is no way to pick a saved picture from the camera roll or a
 * computer's files. Only a browser with no camera API at all falls back to
 * the file input, which carries capture="environment" and opens the camera
 * on phones.
 */
function hasLiveCamera(): boolean {
  return typeof navigator !== "undefined" && typeof navigator.mediaDevices?.getUserMedia === "function"
}

/**
 * The owner's small copy of a photo: 640 px on the long edge, 30 to 60 KB,
 * still sharp on a review card on a 3x phone screen, so a page of photos
 * does not download every full one. Null when the phone cannot make one;
 * the photo still goes up without it.
 */
async function thumbnail(photo: Blob): Promise<Blob | null> {
  try {
    const bmp = await createImageBitmap(photo)
    const scale = Math.min(1, 640 / Math.max(bmp.width, bmp.height))
    const canvas = document.createElement("canvas")
    canvas.width = Math.max(1, Math.round(bmp.width * scale))
    canvas.height = Math.max(1, Math.round(bmp.height * scale))
    canvas.getContext("2d")!.drawImage(bmp, 0, 0, canvas.width, canvas.height)
    bmp.close()
    return await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/jpeg", 0.7))
  } catch {
    return null
  }
}

export function CrewCheckClient({ code, initial }: { code: string; initial: CrewView }) {
  const [view, setView] = useState<CrewView>(initial)
  // Fetch the sheets' code as soon as the page is up, while the phone still has
  // the signal that loaded it: crew reach the list a PIN later, often in a back
  // room with none, and a sheet whose code never arrived could not open there.
  useEffect(() => {
    void loadSheets().catch(() => {})
    void loadHow().catch(() => {})
  }, [])
  const [lang, setLangState] = useState<Lang>("en")
  useEffect(() => setLangState(readLang()), [])
  const setLang = (l: Lang) => {
    setLangState(l)
    try {
      localStorage.setItem("checks.lang", l)
    } catch {}
  }
  const t = T[lang]
  const now = useClock(initial.serverNow)
  const [screen, setScreen] = useState<Screen>("home")
  const [who, setWho] = useState<Who | null>(null)
  const [receipt, setReceipt] = useState<Receipt | null>(null)
  // The card the crew member tapped. Morning and Night can be open at once,
  // and either can be worked on. Once one is picked it stays the one on
  // screen: if it closes, the list is gone, never swapped for the other.
  const [picked, setPicked] = useState<string | null>(null)
  const active = picked ? (view.open.find((a) => a.kind === picked) ?? null) : view.active

  // The how-to photos of the open check, fetched and decoded while the phone
  // still has the signal that loaded the page, for the same reason as the
  // sheets above: a crew member opens a how-to a PIN and a walk later, and
  // waiting on the photo then is the second it used to take. A handful per
  // store (the owner adds them by hand), so all of them, not just the first.
  const helpKeys = (active?.sections ?? []).flatMap((s) => s.items.flatMap((i) => i.help?.photos ?? [])).join("\n")
  const warmPhotos = useRef<HTMLImageElement[]>([])
  useEffect(() => {
    if (!helpKeys) return
    const keys = helpKeys.split("\n")
    const idle = window.requestIdleCallback ?? ((f: () => void) => window.setTimeout(f, 200))
    idle(() => {
      warmPhotos.current = keys.map((key) => {
        const img = new Image()
        img.decoding = "async"
        img.src = crewHelpPhotoUrl(code, key)
        img.decode().catch(() => {})
        return img
      })
    })
  }, [code, helpKeys])

  // Keeps every phone on the check in step: others' ticks, the window
  // opening or locking, someone else submitting. With the version of the
  // view on screen, the server answers "unchanged" from one small query and
  // only sends the whole view when something did change.
  const refresh = useCallback(
    async (version?: string) => {
      try {
        const q = version ? `?v=${encodeURIComponent(version)}` : ""
        const res = await fetch(`/api/checks/${encodeURIComponent(code)}/state${q}`, { cache: "no-store" })
        if (!res.ok) return
        const body = (await res.json()) as { unchanged?: boolean; view?: CrewView }
        if (body.view) setView(body.view)
      } catch {}
    },
    [code],
  )
  // The server's clock, as of the first load: window times are server times.
  const clockOffset = useRef(0)
  useEffect(() => {
    clockOffset.current = initial.serverNow - Date.now()
  }, [initial.serverNow])
  // The version of the view on screen when the timer fires, not when it started.
  const poll = useEffectEvent(() => void refresh(view.version))
  // The last tap or key on the page: a screen nobody has touched for a while
  // asks less often (poll-delay.ts).
  const lastTouch = useRef(0)
  useEffect(() => {
    lastTouch.current = Date.now()
  }, [])
  // Waits are worked out from the view on screen each time: see poll-delay.ts.
  const delay = useEffectEvent(() =>
    nextPollDelay(view, Date.now() - lastTouch.current >= IDLE_AFTER_MS, Date.now() + clockOffset.current),
  )
  useEffect(() => {
    if (screen === "done") return
    // Nothing while the phone is locked or the tab is in the background; one
    // check straight away when it comes back, then the timer again.
    let id: number | undefined
    const stop = () => {
      if (id !== undefined) window.clearTimeout(id)
      id = undefined
    }
    const start = () => {
      stop()
      id = window.setTimeout(() => {
        poll()
        start()
      }, delay())
    }
    const onVisibility = () => {
      if (document.hidden) return stop()
      // Someone just unlocked the phone or came back to the tab.
      lastTouch.current = Date.now()
      poll()
      start()
    }
    // The first touch on a screen left alone goes back to the short wait now,
    // not after the long one runs out.
    const onTouch = () => {
      const wasIdle = Date.now() - lastTouch.current >= IDLE_AFTER_MS
      lastTouch.current = Date.now()
      if (wasIdle && !document.hidden) start()
    }
    if (!document.hidden) start()
    document.addEventListener("visibilitychange", onVisibility)
    document.addEventListener("pointerdown", onTouch, { passive: true })
    document.addEventListener("keydown", onTouch)
    return () => {
      stop()
      document.removeEventListener("visibilitychange", onVisibility)
      document.removeEventListener("pointerdown", onTouch)
      document.removeEventListener("keydown", onTouch)
    }
    // A new view (a window opened, a list changed) re-plans the wait from it.
  }, [screen, view.version])

  const signOut = useCallback(() => {
    setWho(null)
    setReceipt(null)
    setScreen("home")
    void refresh()
  }, [refresh])

  // The check closed or was submitted under someone's feet.
  const listGone = (screen === "list" || screen === "pin") && !active

  return (
    <main className="ct-root ckc ckb" lang={lang}>
      <div className="ckc__col">
        <header className="ckb__band">
          <img src="/checks-logo.png" alt="Chris N Eddy's" />
          <span className="ckb__store">{shortStoreName(view.store.name)}</span>
          <LangToggle lang={lang} setLang={setLang} />
        </header>
        {(screen === "home" || listGone) && (
          <Home
            view={view}
            t={t}
            lang={lang}
            now={now}
            notice={listGone ? t.closedWhile : null}
            onStart={(kind) => {
              setPicked(kind)
              setScreen(who && who.pass && who.kind === kind && view.open.some((a) => a.kind === kind) ? "list" : "pin")
            }}
          />
        )}
        {screen === "pin" && active && (
          <Pin
            code={code}
            t={t}
            kind={active.kind}
            checkLabel={active.label[lang]}
            onBack={() => setScreen("home")}
            onOk={(w) => {
              setWho(w)
              setScreen("list")
            }}
          />
        )}
        {screen === "list" && active && who && (
          <Checklist
            code={code}
            t={t}
            lang={lang}
            setLang={setLang}
            active={active}
            who={who}
            now={now}
            setView={setView}
            onDone={(r) => {
              setReceipt(r)
              setScreen("done")
            }}
            onSignedOut={signOut}
          />
        )}
        {screen === "done" && receipt && <Done t={t} lang={lang} receipt={receipt} firstName={who?.firstName ?? ""} onHome={signOut} />}
      </div>
    </main>
  )
}

function LangToggle({ lang, setLang }: { lang: Lang; setLang: (l: Lang) => void }) {
  return (
    <div className="ckc__lang" role="group" aria-label="Language / Idioma">
      <button type="button" aria-pressed={lang === "en"} onClick={() => setLang("en")}>
        EN
      </button>
      <button type="button" aria-pressed={lang === "es"} onClick={() => setLang("es")}>
        ES
      </button>
    </div>
  )
}

function counts(a: ActiveCheck) {
  const state = new Map(a.marks.map((m) => [m.itemId, m]))
  let done = 0
  let total = 0
  let photosLeft = 0
  for (const s of a.sections) {
    for (const i of s.items) {
      total += 1
      const m = state.get(i.id)
      if (m?.done) done += 1
      else if (i.photoRequired) photosLeft += 1
    }
  }
  return { done, total, photosLeft, state }
}

function Home({
  view,
  t,
  lang,
  now,
  notice,
  onStart,
}: {
  view: CrewView
  t: Tx
  lang: Lang
  now: number
  notice: string | null
  onStart: (kind: string) => void
}) {
  const a = view.active
  const day = new Date(now).toLocaleDateString(lang === "es" ? "es-US" : "en-US", {
    timeZone: "America/Los_Angeles",
    weekday: "long",
    month: "short",
    day: "numeric",
  })
  const clock = new Date(now)
    .toLocaleTimeString("en-US", { timeZone: "America/Los_Angeles", hour: "numeric", minute: "2-digit" })
    .toLowerCase()
  return (
    <>
      <p className="ckc__dim ckb__date">
        {day} · {clock}
      </p>
      {notice && <div className="ckb__alldone ckb__alldone--warn">{notice}</div>}
      {view.practice && !view.closedToday && <PracticeBanner t={t} />}
      {view.closedToday ? (
        <div className="ckc__hero">
          <h2>{t.closedToday}</h2>
        </div>
      ) : (
        view.rows.map((r) => {
          const open = view.open.find((o) => o.kind === r.kind)
          const live = open !== undefined
          let line = t.opensAt(r.opensLabel)
          let tone = "ckb__tone-dim"
          if (open && open.practice) {
            line = t.practiceOpen
            tone = "ckb__tone-good"
          } else if (open) {
            const canSubmit = now >= open.submitFrom && now <= open.closesAt
            line = canSubmit
              ? t.submitNow(open.dueLabel, durationLabel(open.dueAt - now))
              : t.openUntil(open.submitFromLabel, open.dueLabel)
            tone = "ckb__tone-good"
          } else if (r.autoClosed && r.doneAt) {
            line = t.closedItself(r.doneAt, r.tasksDone, r.tasksTotal)
            tone = r.tasksDone === r.tasksTotal ? "ckb__tone-good" : "ckb__tone-bad"
          } else if ((r.status === "on_time" || r.status === "late") && r.doneBy && r.doneAt) {
            line = t.sentBy(r.doneAt, r.doneBy)
            tone = "ckb__tone-good"
          } else if (r.status === "missed") {
            line = t.missed
            tone = "ckb__tone-bad"
          } else if (r.status === "closed") line = t.closedNow
          else if (r.status === "off") line = t.off
          else if (r.status === "paused") line = t.practiceFrom(r.opensLabel)
          const c = open ? counts(open) : null
          return (
            <button key={r.kind} type="button" className="ckb__card" data-live={live} disabled={!live} onClick={() => onStart(r.kind)}>
              <span style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <h2>{r.label[lang]}</h2>
                {live ? (
                  <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" aria-hidden>
                    <path d="M9 5l7 7-7 7" />
                  </svg>
                ) : (
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
                    <rect x="5" y="11" width="14" height="9" rx="1" />
                    <path d="M8 11V8a4 4 0 0 1 8 0v3" />
                  </svg>
                )}
              </span>
              <span className={`ckb__line ${tone}`}>{line}</span>
              {c && <span className="ckc__dim ckb__progress">{t.progress(c.done, c.total)}</span>}
            </button>
          )
        })
      )}
      {!a && !view.closedToday && (
        <p className="ckc__dim ckb__progress">
          {view.next ? t.nextOpens(view.next.label[lang], view.next.opensLabel) : t.allDone}
        </p>
      )}
      {a && <p className="ckc__dim ckb__help">{t.pickHelp}</p>}
    </>
  )
}

function Pin({
  code,
  t,
  kind,
  checkLabel,
  onBack,
  onOk,
}: {
  code: string
  t: Tx
  kind: string
  checkLabel: string
  onBack: () => void
  onOk: (w: Who) => void
}) {
  const [digits, setDigits] = useState("")
  const [error, setError] = useState("")
  const [shake, setShake] = useState(false)
  const [busy, setBusy] = useState(false)
  const [forgot, setForgot] = useState(false)

  const submit = useCallback(
    async (pin: string) => {
      setBusy(true)
      setError("")
      try {
        const res = await fetch(`/api/checks/${encodeURIComponent(code)}/pin`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ pin, kind }),
        })
        const body = await res.json().catch(() => ({}))
        if (!res.ok) {
          setError(body.error ?? "That didn't work. Try again.")
          setShake(true)
          setDigits("")
          window.setTimeout(() => setShake(false), 400)
          return
        }
        onOk(body as Who)
      } catch {
        setError(t.offline)
        setDigits("")
      } finally {
        setBusy(false)
      }
    },
    [code, kind, onOk, t.offline],
  )

  // The fourth digit sends the PIN. Sent from here, never from inside a
  // state updater: React may run an updater twice, and that was two requests.
  const press = (d: string) => {
    if (busy || digits.length >= 4) return
    setError("")
    const next = digits + d
    setDigits(next)
    if (next.length === 4) void submit(next)
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (forgot) return
      if (/^\d$/.test(e.key)) press(e.key)
      else if (e.key === "Backspace") setDigits((c) => c.slice(0, -1))
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  })

  if (forgot) return <ForgotPin code={code} t={t} onBack={() => setForgot(false)} />

  return (
    <>
      <button type="button" className="ckc__btn ckc__btn--ghost ckb__back" onClick={onBack}>
        ‹ {checkLabel}
      </button>
      <div style={{ display: "grid", gap: 4, textAlign: "center", marginTop: 8 }}>
        <h2>{t.enterPin}</h2>
        <p className="ckc__dim" style={{ margin: 0, fontSize: 14 }}>
          {t.pinHelp}
        </p>
      </div>
      <div className={`ckc__dots${shake ? " shake" : ""}`} aria-label={`${digits.length} of 4 digits entered`} role="status">
        {[0, 1, 2, 3].map((i) => (
          <i key={i} className={i < digits.length ? "f" : i === digits.length ? "cur" : ""} />
        ))}
      </div>
      <div className="ckc__err" role="alert">
        {busy ? t.checking : error}
      </div>
      <div className="ckc__pad">
        {["1", "2", "3", "4", "5", "6", "7", "8", "9"].map((d) => (
          <button key={d} type="button" onClick={() => press(d)} aria-label={d}>
            {d}
          </button>
        ))}
        <button type="button" className="x" onClick={() => setForgot(true)}>
          {t.forgot}
        </button>
        <button type="button" onClick={() => press("0")} aria-label="0">
          0
        </button>
        <button type="button" className="x" onClick={() => setDigits((c) => c.slice(0, -1))} aria-label={t.del}>
          ⌫ {t.del}
        </button>
      </div>
    </>
  )
}

/**
 * "Forgot my PIN?": crew type the phone number Harri has for them and the
 * PIN goes to their own email (route `forgot-pin`). The PIN is never shown
 * here, so knowing a coworker's number does not reveal their PIN.
 */
function ForgotPin({ code, t, onBack }: { code: string; t: Tx; onBack: () => void }) {
  const [phone, setPhone] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const [sentTo, setSentTo] = useState<string | null>(null)
  const [locked, setLocked] = useState(false)

  const send = async (e: FormEvent) => {
    e.preventDefault()
    if (busy) return
    setBusy(true)
    setError("")
    try {
      const res = await fetch(`/api/checks/${encodeURIComponent(code)}/forgot-pin`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phone }),
      })
      const body = (await res.json().catch(() => ({}))) as { email?: string; reason?: string; error?: string }
      if (res.ok && body.email) {
        setSentTo(body.email)
        return
      }
      if (body.reason === "locked") setLocked(true)
      setError((body.reason && t.forgotErr[body.reason]) || body.error || t.offline)
    } catch {
      setError(t.offline)
    } finally {
      setBusy(false)
    }
  }

  if (sentTo) {
    return (
      <>
        <div className="ckb__forgot" role="status">
          <h2>{t.sentTitle}</h2>
          <p className="ckc__dim">{t.sentLead(sentTo)}</p>
        </div>
        <button type="button" className="ckc__btn" onClick={onBack}>
          {t.backToPin}
        </button>
      </>
    )
  }

  return (
    <>
      <button type="button" className="ckc__btn ckc__btn--ghost ckb__back" onClick={onBack}>
        ‹ {t.backToPin}
      </button>
      <form className="ckb__forgot" onSubmit={send}>
        <h2>{t.forgotTitle}</h2>
        <p className="ckc__dim">{t.forgotLead}</p>
        <label className="ckb__phone">
          <span>{t.phoneLabel}</span>
          <input
            type="tel"
            inputMode="tel"
            autoComplete="tel-national"
            placeholder="(818) 555-0147"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            disabled={locked}
            aria-invalid={error ? true : undefined}
          />
        </label>
        <div className="ckc__err" role="alert">
          {error}
        </div>
        <button type="submit" className="ckc__btn" disabled={busy || locked || phone.replace(/\D/g, "").length < 10}>
          {busy ? t.sending : t.sendPin}
        </button>
      </form>
    </>
  )
}

/**
 * A tick that could not reach the server, kept until the signal is back.
 * `hasPhoto` marks a tick whose photo is kept in IndexedDB (`offline-photos`)
 * rather than in localStorage; after a reload `photo` is filled back in from there.
 */
type Queued = { itemId: string; done: boolean; note?: string; seen?: string; photo?: Blob; hasPhoto?: boolean; failingSince?: number }
/**
 * How long the server may keep failing one tick (a 5xx answer, not a lost
 * signal) before it is given up. Without a limit, one tick that can never be
 * saved would hold up Submit for good. Only counted while it is the one tick
 * failing: when others fail too, the server is down and all of them wait.
 */
const GIVE_UP_MS = 15 * 60_000
/** In the last 15 minutes before a check closes itself, the header turns yellow and the phone buzzes once. */
const CLOSING_SOON_MS = 15 * 60_000
const FLUSH_MS = 5_000

/**
 * One queue per person: a tick kept on a shared phone is only ever sent with
 * the PIN of whoever tapped it, never under the next person's name.
 */
function queueKey(code: string, a: ActiveCheck, name: string) {
  return `checks.queue.${code}.${a.kind}.${a.day}.${name}`
}
/** Ticks other people left waiting on this phone for this check. */
function othersWaiting(code: string, a: ActiveCheck, name: string): Array<{ name: string; items: string[] }> {
  const prefix = queueKey(code, a, "")
  try {
    return Object.keys(localStorage)
      .filter((k) => k.startsWith(prefix) && k !== prefix + name)
      .map((k) => ({ name: k.slice(prefix.length), items: readQueue(k).filter((q) => q.done).map((q) => q.itemId) }))
  } catch {
    return []
  }
}
function readQueue(key: string): Queued[] {
  try {
    const raw = localStorage.getItem(key)
    return raw ? (JSON.parse(raw) as Queued[]) : []
  } catch {
    return []
  }
}
function writeQueue(key: string, q: Queued[]) {
  try {
    // The photo itself goes to IndexedDB (see `keep`); localStorage only notes that there is one.
    const plain = q.map(({ photo, ...rest }) => (photo || rest.hasPhoto ? { ...rest, hasPhoto: true } : rest))
    if (plain.length === 0) localStorage.removeItem(key)
    else localStorage.setItem(key, JSON.stringify(plain))
  } catch {}
}

function Checklist({
  code,
  t,
  lang,
  setLang,
  active,
  who,
  now,
  setView,
  onDone,
  onSignedOut,
}: {
  code: string
  t: Tx
  lang: Lang
  setLang: (l: Lang) => void
  active: ActiveCheck
  who: Who
  now: number
  setView: (v: CrewView) => void
  onDone: (r: Receipt) => void
  onSignedOut: () => void
}) {
  const qKey = queueKey(code, active, who.name)
  const [left] = useState(() => othersWaiting(code, active, who.name))
  /** Ticks kept on the phone while there is no signal, oldest first. */
  const queue = useRef<Queued[]>(readQueue(qKey))
  /** Taps sent but not answered yet, or waiting for signal, shown as if they had landed. */
  const [pending, setPending] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(queue.current.map((q) => [q.itemId, q.done])),
  )
  const [queued, setQueued] = useState(queue.current.length)
  /**
   * False until photos kept from before a reload are back in the queue. A
   * flush before then would send those ticks without their photos.
   */
  const photosBack = useRef(false)
  /** Photo ticks whose photo is not (yet) stored on the phone; kept in memory only. */
  const saving = useRef(new Set<Queued>())
  /** Write the queue, minus ticks whose photo is not stored yet: a tick noted as having a photo always has one to find. */
  const persist = () => writeQueue(qKey, queue.current.filter((x) => !saving.current.has(x)))
  /** The task being flagged, with the note and mark it had when the sheet opened. */
  const [flagFor, setFlagFor] = useState<{ item: CrewItem; note: string; seen?: string } | null>(null)
  /** A done task someone tapped: shows who did it, and undo is a second, deliberate tap. */
  const [doneFor, setDoneFor] = useState<CrewItem | null>(null)
  /** The ⋯ menu on a task not done yet: a note, or the photo. */
  const [menuFor, setMenuFor] = useState<CrewItem | null>(null)
  /** The task whose how-to is open: the owner's photos and steps. */
  const [howFor, setHowFor] = useState<CrewItem | null>(null)
  /** Kept apart from howFor so the sheet slides out with its content still in it. */
  const [howOpen, setHowOpen] = useState(false)
  /** Tasks with tickable steps whose step list is open, by task id. */
  const [stepsOpen, setStepsOpen] = useState<Record<string, boolean>>({})
  const [photoFor, setPhotoFor] = useState<{ item: CrewItem; blob: Blob; url: string } | null>(null)
  /** The task the live camera is open for. */
  const [shootFor, setShootFor] = useState<CrewItem | null>(null)
  /** Sections folded or unfolded by hand; untouched ones fold when they are all done. */
  const [folded, setFolded] = useState<Record<string, boolean>>({})
  /** The top bar's dropdown: sign out, language, close time, jump to a section. */
  const [menuOpen, setMenuOpen] = useState(false)
  const head = useRef<HTMLDivElement>(null)
  const menuBtn = useRef<HTMLButtonElement>(null)
  // A tap anywhere outside the bar and its menu closes it, and Escape closes
  // it and hands focus back to the button that opened it.
  useEffect(() => {
    if (!menuOpen) return
    const onDown = (e: PointerEvent) => {
      if (!head.current?.contains(e.target as Node)) setMenuOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return
      setMenuOpen(false)
      menuBtn.current?.focus()
    }
    document.addEventListener("pointerdown", onDown)
    document.addEventListener("keydown", onKey)
    return () => {
      document.removeEventListener("pointerdown", onDown)
      document.removeEventListener("keydown", onKey)
    }
  }, [menuOpen])
  const [error, setError] = useState("")
  const [sending, setSending] = useState(false)
  const camera = useRef<HTMLInputElement>(null)
  const cameraFor = useRef<CrewItem | null>(null)

  const txt = (en: string, es: string | null) => (lang === "es" && es ? es : en)
  const base = counts(active)
  const stateOf = (id: string): { done: boolean; mark: CrewMarkState | undefined } => {
    const mark = base.state.get(id)
    return { done: id in pending ? pending[id] : Boolean(mark?.done), mark }
  }
  // Someone else undid the task while this sheet was open: nothing left to keep.
  const doneForGone = doneFor !== null && !base.state.get(doneFor.id)?.done
  useEffect(() => {
    if (doneForGone) setDoneFor(null)
  }, [doneForGone])
  const done = active.sections.reduce((n, s) => n + s.items.filter((i) => stateOf(i.id).done).length, 0)
  const photosLeft = active.sections.reduce((n, s) => n + s.items.filter((i) => i.photoRequired && !stateOf(i.id).done).length, 0)
  const tasksLeft = base.total - done - photosLeft
  const canSubmit = active.practice || (now >= active.submitFrom && now <= active.closesAt)
  const others = active.people.filter((p) => p !== who.name)
  const leftMs = active.closesAt - now
  const closingSoon = !active.practice && leftMs > 0 && leftMs <= CLOSING_SOON_MS && done < base.total

  // One buzz when the last 15 minutes start, on phones that can.
  const buzzed = useRef(false)
  useEffect(() => {
    if (!closingSoon || buzzed.current) return
    buzzed.current = true
    try {
      navigator.vibrate?.([200, 100, 200])
    } catch {}
  }, [closingSoon])

  const clearPending = (id: string) =>
    setPending((p) => {
      const { [id]: _, ...rest } = p
      return rest
    })

  /** Signs out once the message has been read; never the next person, who may be in by then. */
  const signOutTimer = useRef<number | undefined>(undefined)
  const signOutSoon = () => {
    window.clearTimeout(signOutTimer.current)
    signOutTimer.current = window.setTimeout(onSignedOut, 2500)
  }
  useEffect(() => () => window.clearTimeout(signOutTimer.current), [])

  /**
   * One request. Only "refused" is the app saying no. "offline" never reached
   * the server or found it turning everyone away; "busy" is the server failing
   * on this one; "signedout" is a PIN that timed out. Those three keep the tick.
   */
  const post = async (q: Queued): Promise<"ok" | "refused" | "offline" | "busy" | "signedout"> => {
    try {
      const form = new FormData()
      form.set("pass", who.pass)
      form.set("itemId", q.itemId)
      form.set("done", q.done ? "1" : "0")
      if (q.note) form.set("note", q.note)
      if (q.seen) form.set("seen", q.seen)
      if (q.photo) {
        form.set("photo", q.photo, `${q.itemId}.jpg`)
        const small = await thumbnail(q.photo)
        if (small) form.set("thumb", small, `${q.itemId}.thumb.jpg`)
      }
      const res = await fetch(`/api/checks/${encodeURIComponent(code)}/mark`, { method: "POST", body: form })
      const body = (await res.json().catch(() => ({}))) as { error?: string; view?: CrewView }
      // Too many ticks at once from one store's Wi-Fi: the next try gets through.
      if (res.status === 429) return "offline"
      if (res.status >= 500) {
        // A gateway error with no answer from the app is the network's.
        if (res.status >= 502 && !body.error) return "offline"
        return "busy"
      }
      if (body.view) setView(body.view)
      if (!res.ok) {
        setError(body.error ?? t.offline)
        if (res.status === 401) {
          signOutSoon()
          return "signedout"
        }
        return "refused"
      }
      return "ok"
    } catch {
      return "offline"
    }
  }

  const keep = (q: Queued) => {
    // The newest tap on a task replaces any older one still waiting.
    queue.current = [...queue.current.filter((x) => x.itemId !== q.itemId), q]
    // Photo first, so a tick noted as having one always has one to find.
    if (q.photo) {
      saving.current.add(q)
      void savePhoto(qKey, q.itemId, q.photo).then((stored) => {
        // Not stored (no IndexedDB, disk full): the tick stays memory-only, so a
        // reload can never pair it with an older photo left for the same task.
        if (stored) saving.current.delete(q)
        persist()
      })
    } else {
      void deletePhoto(qKey, q.itemId)
      persist()
    }
    setQueued(queue.current.length)
  }

  /** The flush in progress, so a second caller (Submit) waits for it instead of skipping. */
  const flushing = useRef<Promise<void> | null>(null)
  const flush = useCallback((): Promise<void> => {
    if (flushing.current) return flushing.current
    if (queue.current.length === 0 || !photosBack.current) return Promise.resolve()
    const run = (async () => {
      try {
        /** Ticks the server failed on in this round: the others still get their turn. */
        const failed = new Set<Queued>()
        for (;;) {
          const q = queue.current.find((x) => !failed.has(x))
          if (!q) break
          const r = await post(q)
          if (r === "offline" || r === "signedout") break
          if (r === "busy") {
            failed.add(q)
            // Two in one round is the server, not one bad tick: wait for the next round.
            if (failed.size > 1) {
              for (const f of failed) f.failingSince = undefined
              persist()
              break
            }
            q.failingSince ??= Date.now()
            if (Date.now() - q.failingSince < GIVE_UP_MS || queue.current.some((x) => !failed.has(x))) {
              persist()
              continue
            }
            setError(t.offline)
          }
          // By identity: a tap while this was in flight may have reordered the queue.
          queue.current = queue.current.filter((x) => x !== q)
          persist()
          if (q.photo && !queue.current.some((x) => x.itemId === q.itemId)) void deletePhoto(qKey, q.itemId)
          setQueued(queue.current.length)
          // A newer tap on the same task may be waiting behind this one.
          if (!queue.current.some((x) => x.itemId === q.itemId)) clearPending(q.itemId)
        }
      } finally {
        flushing.current = null
      }
    })()
    flushing.current = run
    return run
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [qKey])
  // After a reload: put the kept photos back on their ticks, then let the queue send.
  const restorePhotos = useEffectEvent(async () => {
    const photos = await loadPhotos(qKey)
    const lost: string[] = []
    queue.current = queue.current.flatMap((q) => {
      if (!q.hasPhoto || q.photo) return [q]
      const photo = photos.get(q.itemId)
      if (photo) return [{ ...q, photo }]
      lost.push(q.itemId)
      return []
    })
    // A photo the phone could not keep: drop its tick so the task asks for the photo again.
    for (const id of lost) if (!queue.current.some((x) => x.itemId === id)) clearPending(id)
    persist()
    setQueued(queue.current.length)
    photosBack.current = true
    void flush()
  })
  useEffect(() => {
    if (queue.current.some((q) => q.hasPhoto && !q.photo)) void restorePhotos()
    else {
      // Nothing to put back, but still clear photos too old to send.
      void loadPhotos(qKey)
      photosBack.current = true
      void flush()
    }
  }, [flush, qKey])
  useEffect(() => {
    if (queued === 0) return
    const id = window.setInterval(() => void flush(), FLUSH_MS)
    const onOnline = () => void flush()
    window.addEventListener("online", onOnline)
    void flush()
    return () => {
      window.clearInterval(id)
      window.removeEventListener("online", onOnline)
    }
  }, [queued, flush])

  const send = async (item: CrewItem, opts: { done: boolean; note?: string; photo?: Blob; seen?: string }) => {
    setError("")
    setPending((p) => ({ ...p, [item.id]: opts.done }))
    const q: Queued = { itemId: item.id, ...opts }
    // Behind a tick still waiting for signal: wait in line, so they land in order.
    if (queue.current.length > 0) {
      keep(q)
      return true
    }
    const r = await post(q)
    if (r === "offline" || r === "busy" || r === "signedout") {
      keep(q)
      return true
    }
    clearPending(item.id)
    return r === "ok"
  }

  const openCamera = (item: CrewItem) => {
    if (hasLiveCamera()) {
      setShootFor(item)
      return
    }
    cameraFor.current = item
    camera.current?.click()
  }
  /** A step inside a task: a tick, or (on a ticked step) an undo of the tick this phone shows. */
  const tapStep = (item: CrewItem, k: number) => {
    const id = stepMarkId(item.id, k)
    const s = stateOf(id)
    void send({ ...item, id }, s.done ? { done: false, seen: s.mark?.markId } : { done: true })
  }
  const tap = (item: CrewItem) => {
    const s = stateOf(item.id)
    // A task with steps is done by ticking its steps: the box opens them,
    // until every step is ticked (then a photo task opens its camera).
    const stepsLeft = item.help?.ticks ? tickSteps(item.help.en).some((_, k) => !stateOf(stepMarkId(item.id, k)).done) : false
    if (!s.done && stepsLeft) {
      setStepsOpen((o) => ({ ...o, [item.id]: !o[item.id] }))
      return
    }
    if (s.done) {
      // Never untick on one tap: another person's phone may have just ticked
      // it. Show who did it; undo is a separate button.
      if (!(item.id in pending)) setDoneFor(item)
    }
    else if (item.photoRequired) openCamera(item)
    else void send(item, { done: true })
  }

  const submit = async () => {
    setSending(true)
    setError("")
    try {
      // Twice: the first may be a flush already running that started before the last tap.
      await flush()
      await flush()
      if (queue.current.length > 0) {
        setError(t.queued(queue.current.length))
        return
      }
      const res = await fetch(`/api/checks/${encodeURIComponent(code)}/submit`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pass: who.pass }),
      })
      const body = (await res.json().catch(() => ({}))) as { error?: string; view?: CrewView; receipt?: Receipt }
      if (!res.ok || !body.receipt) {
        if (body.view) setView(body.view)
        setError(body.error ?? t.offline)
        if (res.status === 401) signOutSoon()
        return
      }
      onDone(body.receipt)
    } catch {
      setError(t.offline)
    } finally {
      setSending(false)
    }
  }

  const label = active.label[lang]
  /** From the menu: opens the section if it was folded, and brings its heading under the bar. */
  const jumpTo = (id: string) => {
    setMenuOpen(false)
    setFolded((f) => ({ ...f, [id]: false }))
    window.requestAnimationFrame(() => {
      const sec = document.getElementById(`ckb-sec-${id}`)
      if (!sec) return
      const smooth = !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
      sec.scrollIntoView({ block: "start", behavior: smooth ? "smooth" : "auto" })
      sec.querySelector<HTMLButtonElement>("button")?.focus({ preventScroll: true })
    })
  }
  const leftText = t.left(tasksLeft, photosLeft)
  const closeAt = new Date(active.closesAt).toLocaleTimeString(lang === "es" ? "es-US" : "en-US", {
    hour: "numeric",
    minute: "2-digit",
    timeZone: "America/Los_Angeles",
  }).toLowerCase()

  return (
    <>
      <div ref={head} className={`ckc__head ckb__head${closingSoon ? " ckb__head--soon" : ""}`}>
        <div className="ckb__bar">
          <b className="ckb__barname">{label}</b>
          <div className="ckb__prog">
            <i aria-hidden>
              <s style={{ width: `${base.total ? (done / base.total) * 100 : 0}%` }} />
            </i>
            <span>
              <span>{t.doneOf(done, base.total)}</span>
              {!active.practice && leftMs > 0 && <span role="timer">{t.timeLeft(shortDuration(leftMs))}</span>}
            </span>
          </div>
          <button
            ref={menuBtn}
            type="button"
            className="ckb__menubtn"
            aria-label={t.menu}
            aria-expanded={menuOpen}
            aria-controls="ckb-menu"
            onClick={() => setMenuOpen((o) => !o)}
          >
            <span aria-hidden>▾</span>
          </button>
        </div>
        {closingSoon && (
          <div className="ckb__soon" role="alert">
            {t.closingSoon(durationLabel(leftMs))}
          </div>
        )}
        {menuOpen && (
          <div id="ckb-menu" className="ckb__menu">
            <div className="ckb__menurow">
              <span>{t.hi(who.firstName)}</span>
              <button type="button" className="ckc__flagbtn" onClick={onSignedOut}>
                {t.notYou}
              </button>
            </div>
            <div className="ckb__menurow">
              <span>{!active.practice && t.closesAt(closeAt)}</span>
              <LangToggle lang={lang} setLang={setLang} />
            </div>
            {others.length > 0 && (
              <span className="ckb__who">
                <i />
                {t.alsoOn(others.join(", "))}
              </span>
            )}
            <span className="ckb__menulabel">{t.jumpTo}</span>
            {active.sections.map((s) => {
              const left = s.items.filter((i) => !stateOf(i.id).done).length
              return (
                <button key={s.id} type="button" className={`ckb__jump${left === 0 ? " done" : ""}`} onClick={() => jumpTo(s.id)}>
                  <span>{txt(s.en, s.es)}</span>
                  <span className="ck-mono">
                    {s.items.length - left} / {s.items.length}
                  </span>
                </button>
              )
            })}
          </div>
        )}
      </div>

      {active.practice && <PracticeBanner t={t} />}
      {left.map((o) => {
        const n = o.items.filter((id) => !stateOf(id).done).length
        return n === 0 ? null : (
          <div key={o.name} className="ckb__queued" role="status">
            {t.leftBy(n, o.name)}
          </div>
        )
      })}
      {queued > 0 && (
        <div className="ckb__queued" role="status">
          {t.queued(queued)}
        </div>
      )}

      {done === base.total && (
        <div className="ckb__alldone">
          {t.allTasksDone} {canSubmit ? t.tapSubmit : t.comeBack(active.submitFromLabel, active.dueLabel)}
        </div>
      )}

      {active.sections.map((s) => {
        const left = s.items.filter((i) => !stateOf(i.id).done).length
        const isFolded = folded[s.id] ?? left === 0
        const name = txt(s.en, s.es)
        return (
          <section key={s.id} id={`ckb-sec-${s.id}`} className="ckb__sec" aria-label={name}>
            <button
              type="button"
              className={`ckb__sechead${left === 0 ? " done" : ""}`}
              aria-expanded={!isFolded}
              onClick={() => setFolded((f) => ({ ...f, [s.id]: !isFolded }))}
            >
              <b>{name}</b>
              <span className="ck-mono">
                {s.items.length - left} / {s.items.length} · {t.sectionLeft(left)}
              </span>
              <span className="ckb__caret" aria-hidden>
                ›
              </span>
            </button>
            {!isFolded &&
              s.items.map((i) => {
                const { done: isDone, mark } = stateOf(i.id)
                const waiting = i.id in pending
                const flagged = isDone && Boolean(mark?.note) && !waiting
                // The owner sent a photo back: the untick carries their note.
                const redo = !isDone && !waiting && mark && !mark.done && mark.note ? mark.note : null
                const task = txt(i.en, i.es)
                const cls = `ckc__row${isDone ? " done" : ""}${flagged ? " is-flag" : ""}${!isDone && i.photoRequired ? " cam" : ""}${redo ? " is-redo" : ""}`
                const lines = i.help?.ticks ? tickLinesFor(i.help, lang) : null
                const stepCount = lines ? lines.filter((l) => l.k !== null).length : 0
                const stepsDone = lines ? lines.filter((l) => l.k !== null && stateOf(stepMarkId(i.id, l.k)).done).length : 0
                const showSteps = Boolean(lines) && Boolean(stepsOpen[i.id])
                // With tickable steps, How keeps only the photos: the steps are on the list.
                const howButton = Boolean(i.help) && !(i.help!.ticks && i.help!.photos.length === 0)
                return (
                  <Fragment key={i.id}>
                  <div className={`ckb__task${howButton ? " has-help" : ""}${isDone ? " is-done" : ""}`}>
                    <button type="button" className={cls} aria-pressed={isDone} onClick={() => tap(i)}>
                      <span className="ck">{flagged ? "!" : isDone ? "✓" : i.photoRequired ? <CameraIcon size={16} /> : ""}</span>
                      <span>
                        {task}
                        {isDone && mark && !waiting && <span className="ckb__stamp">{t.stamp(mark.at, mark.by, mark.hasPhoto)}</span>}
                        {flagged && (
                          <small>
                            {t.needsAttention} · {mark!.note}
                          </small>
                        )}
                        {redo && <small className="ckb__redo">{t.redo(redo)}</small>}
                        {!isDone && i.photoRequired && !lines && <span className="ckb__need">{t.photoRequired}</span>}
                        {lines && !isDone && (
                          <>
                            <span className="ckb__steps-line">{t.stepsLine(stepCount, stepsDone)}</span>
                            <span className="ckb__steps-bar" aria-hidden>
                              {lines.map((l) => (l.k === null ? null : <i key={l.k} className={stateOf(stepMarkId(i.id, l.k)).done ? "on" : ""} />))}
                            </span>
                            <span className="ckb__steps-open">{showSteps ? t.hideSteps : t.showSteps(stepCount)}</span>
                          </>
                        )}
                      </span>
                    </button>
                    {howButton && (
                      <button type="button" className="ckb__how" aria-label={t.howFor(task)} onClick={() => {
                          setHowFor(i)
                          setHowOpen(true)
                        }}>
                        {i.help!.photos.length > 0 ? <PictureIcon /> : <StepsIcon />}
                        <small>{t.how}</small>
                      </button>
                    )}
                    {!isDone && (
                      <button type="button" className="ckb__more" aria-label={t.more(task)} onClick={() => setMenuFor(i)}>
                        ⋯
                      </button>
                    )}
                  </div>
                  {showSteps && lines && !isDone && (
                    <div className="ckb__steps" role="group" aria-label={task}>
                      <p className="ckc__dim">{stepsDone === stepCount && i.photoRequired ? t.stepsPhoto : t.stepsHelp}</p>
                      {lines.map((l, n) => {
                        if (l.k === null) return <b key={`h${n}`} className="ckb__stephead">{l.head}</b>
                        const sid = stepMarkId(i.id, l.k)
                        const st = stateOf(sid)
                        return (
                          <button key={sid} type="button" className={`ckb__step${st.done ? " done" : ""}`} aria-pressed={st.done} onClick={() => tapStep(i, l.k)}>
                            <span className="ck" aria-hidden>{st.done ? "✓" : ""}</span>
                            <span>
                              <StepText text={l.text} />
                              {st.done && st.mark && !(sid in pending) && <span className="ckb__stamp">{t.stamp(st.mark.at, st.mark.by, false)}</span>}
                            </span>
                          </button>
                        )
                      })}
                    </div>
                  )}
                  </Fragment>
                )
              })}
          </section>
        )
      })}
      <p className="ckc__dim" style={{ fontSize: 12.5 }}>{t.undoHelp}</p>

      <div className="ckc__foot" style={{ padding: "10px 16px max(14px, env(safe-area-inset-bottom, 0px))" }}>
        <div className="ckc__err" role="alert" style={{ minHeight: error ? 20 : 0 }}>
          {error}
        </div>
        {!canSubmit ? (
          <button type="button" className="ckc__btn" disabled>
            {t.submitOpens(active.submitFromLabel)}
          </button>
        ) : leftText ? (
          <button type="button" className="ckc__btn" disabled>
            {leftText}
          </button>
        ) : (
          <button type="button" className="ckc__btn" disabled={sending} onClick={submit}>
            {sending ? t.sending : active.practice ? t.practiceSubmit(label) : t.submitCheck(label)}
          </button>
        )}
      </div>

      <input
        ref={camera}
        type="file"
        accept="image/*"
        capture="environment"
        hidden
        onChange={async (e) => {
          const file = e.target.files?.[0]
          e.target.value = ""
          const item = cameraFor.current
          if (!file || !item) return
          const blob = await compress(file)
          setPhotoFor({ item, blob, url: URL.createObjectURL(blob) })
        }}
      />
      {menuFor && (
        <TaskMenu
          key={menuFor.id}
          t={t}
          title={txt(menuFor.en, menuFor.es)}
          photo={menuFor.photoRequired}
          onNote={() => {
            const mark = stateOf(menuFor.id).mark
            setFlagFor({ item: menuFor, note: "", seen: mark?.markId })
          }}
          onPhoto={() => openCamera(menuFor)}
          onClosed={() => setMenuFor((m) => (m === menuFor ? null : m))}
        />
      )}
      {howFor?.help && (
        <HowSheet
          t={t}
          open={howOpen}
          onOpenChange={setHowOpen}
          code={code}
          title={txt(howFor.en, howFor.es)}
          steps={howFor.help.ticks ? [] : lang === "es" && howFor.help.es.length > 0 ? howFor.help.es : howFor.help.en}
          photos={howFor.help.photos}
          done={stateOf(howFor.id).done}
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
          key={shootFor.id}
          t={t}
          title={txt(shootFor.en, shootFor.es)}
          onShot={(blob) => {
            setShootFor(null)
            setPhotoFor({ item: shootFor, blob, url: URL.createObjectURL(blob) })
          }}
          onClosed={() => setShootFor((s) => (s === shootFor ? null : s))}
        />
      )}
      {photoFor && (
        <PhotoSheet
          key={photoFor.url}
          t={t}
          title={txt(photoFor.item.en, photoFor.item.es)}
          url={photoFor.url}
          onRetake={() => openCamera(photoFor.item)}
          onUse={() => send(photoFor.item, { done: true, photo: photoFor.blob })}
          onClosed={() => {
            URL.revokeObjectURL(photoFor.url)
            // A retake may already have put the next photo here.
            setPhotoFor((p) => (p === photoFor ? null : p))
          }}
          error={error}
        />
      )}
      {flagFor && (
        <FlagSheet
          key={flagFor.item.id}
          t={t}
          current={flagFor.note}
          onSave={(note) => void send(flagFor.item, { done: true, note })}
          onRemove={() => void send(flagFor.item, { done: false, seen: flagFor.seen })}
          onClosed={() => setFlagFor((f) => (f === flagFor ? null : f))}
        />
      )}
      {doneFor && (() => {
        const mark = stateOf(doneFor.id).mark
        if (!mark?.done) return null
        return (
          <DoneSheet
            key={doneFor.id}
            t={t}
            title={txt(doneFor.en, doneFor.es)}
            mark={mark}
            mine={mark.by === who.name}
            onPhoto={doneFor.photoRequired && !mark.hasPhoto ? () => openCamera(doneFor) : undefined}
            onUndo={() => void send(doneFor, { done: false, seen: mark.markId })}
            onClosed={() => setDoneFor((d) => (d === doneFor ? null : d))}
          />
        )
      })()}
    </>
  )
}


/** Said on the store page and over the list while the owner has checks paused. */
function PracticeBanner({ t }: { t: Tx }) {
  return (
    <div className="ckb__practice" role="note">
      <b>{t.practiceTitle}</b>
      <span>{t.practiceHelp}</span>
    </div>
  )
}

function PictureIcon({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
      <rect x="3" y="5" width="18" height="14" />
      <circle cx="9" cy="10" r="1.8" />
      <path d="M21 16l-5-5-8 8" />
    </svg>
  )
}

function StepsIcon({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
      <path d="M6 3h9l4 4v14H6z" />
      <path d="M9 11h7M9 15h7" />
    </svg>
  )
}

function CameraIcon({ size = 20 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
      <path d="M3 7h4l2-3h6l2 3h4v13H3z" />
      <circle cx="12" cy="13" r="4" />
    </svg>
  )
}




function Done({
  t,
  lang,
  receipt,
  firstName,
  onHome,
}: {
  t: Tx
  lang: Lang
  receipt: Receipt
  firstName: string
  onHome: () => void
}) {
  const [left, setLeft] = useState(10)
  useEffect(() => {
    const id = window.setInterval(() => setLeft((s) => s - 1), 1000)
    return () => window.clearInterval(id)
  }, [])
  useEffect(() => {
    if (left <= 0) onHome()
  }, [left, onHome])
  const day = new Date(`${receipt.day}T12:00:00Z`).toLocaleDateString(lang === "es" ? "es-US" : "en-US", {
    timeZone: "UTC",
    weekday: "short",
    month: "short",
    day: "numeric",
  })
  return (
    <>
      <div className="ckc__done">
        <div className="ckc__big" aria-hidden>
          ✓
        </div>
        <h1>{receipt.practice ? t.practiceDoneTitle(receipt.check[lang]) : t.doneTitle(receipt.check[lang])}</h1>
        <p className="ckc__dim" style={{ margin: 0 }}>
          {receipt.practice ? t.practiceThanks(firstName) : t.thanks(firstName)}
        </p>
        <div className="ckc__receipt">
          <div>
            <span className="ckc__dim">{receipt.practice ? t.practiceTitle : t.submitted}</span>
            <b>
              {day} · {receipt.at}
            </b>
          </div>
          {receipt.people.length > 0 && (
            <div>
              <span className="ckc__dim">{t.doneBy}</span>
              <b>{receipt.people.join(", ")}</b>
            </div>
          )}
          <div>
            <span className="ckc__dim">{t.store}</span>
            <b>{t.tasks(receipt.tasks, receipt.photos)}</b>
          </div>
          {receipt.next && (
            <div>
              <span className="ckc__dim">{t.nextCheck}</span>
              <b>
                {receipt.next.label[lang]} · {receipt.next.opensLabel}
              </b>
            </div>
          )}
        </div>
      </div>
      <div className="ckc__push">
        <button type="button" className="ckc__btn ckc__btn--ghost" onClick={onHome}>
          {t.backHome}
        </button>
        <p className="ck-mono" style={{ textAlign: "center", margin: 0 }}>
          {t.signsOut(Math.max(0, left))}
        </p>
      </div>
    </>
  )
}

/** A step's words, with each temperature ("375°") in a yellow tag so it can't be misread. */
function StepText({ text }: { text: string }) {
  const parts = text.split(/(\d{2,3}\s?°F?)/)
  return (
    <>
      {parts.map((p, n) => (n % 2 === 1 ? <b key={n} className="ckb__temp">{p.replace(/\s/g, "")}</b> : p))}
    </>
  )
}
