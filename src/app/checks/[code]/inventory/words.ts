import type { CrewCountItem } from "@/lib/checks/count-view"
import { FRACTIONS, fmt, sayNumber, unitOf } from "@/components/count-flow/numbers"
import type { CountText, Lang } from "@/components/count-flow/text"

/**
 * The words only the crew phone's inventory says, beside the ones it shares
 * with the owner's (`COUNT_TEXT`). Spanish as the kitchen says it.
 */
const items = (n: number) => (n === 1 ? "1 item" : `${n} items`)
const articulos = (n: number) => (n === 1 ? "1 artículo" : `${n} artículos`)

export const CREW_TEXT = {
  en: {
    weekFor: "This inventory is for the week ending ",
    left: (n: number) => `${n} left`,
    done: "Done",
    next: "Next: ",
    leftInAll: (n: number) => `${n} left in all`,
    checkSend: "Check and send",
    everyDone: "Every item is done",
    of: (a: number, b: number) => `${a} of ${b}`,
    check: "Check",
    shelfHint: "Count what is on the shelf",
    openOne: "Open one? How full",
    less: "One less",
    more: "One more",
    tapToType: "Tap to type a number",
    point: "Point",
    closePad: "Close the number pad",
    addNext: "Add it and next",
    nowIs: "Now it is ",
    addTo: "Add to what you entered",
    addToNow: "Add to what it has now",
    replace: "Replace what you entered",
    replaceNow: "Replace what it has now",
    leave: "Leave it as it is",
    startOver: "Start over",
    wasLine: "It was: ",
    typedLine: "You typed: ",
    changing: "Changing",
    sentLine: "Sent: ",
    tapWhy: "Tap why it is changing",
    changeSaved: "Change saved",
    changedWas: "Changed, it was ",
    onPhone: "Saved on this phone",
    notSent: (what: string) => `Not sent. You typed ${what}`,
    noSignal: "No signal. Keep going, it’s saved on this phone and sends later.",
    noSignalSend: "No signal. Leave this page open and it sends by itself.",
    backItems: (n: number) => `Back online. ${items(n)} sent.`,
    backSent: "Back online. Inventory sent.",
    queuedTitle: "Saved on this phone",
    queuedSub: "Leave this page open. It sends by itself when you have signal.",
    thanks: (n: string) => (n ? `Thanks, ${n}. Your manager can see it now.` : "Thanks. Your manager can see it now."),
    store: "Store",
    sent: "Sent",
    finished: "Finished",
    items: "Items",
    nextInv: "Next inventory",
    openNow: "Open now",
    weekIn: (who: string | null, day: string) => `This week’s inventory is in, sent ${day}${who ? ` by ${who}` : ""}. The next one opens Monday.`,
    closedByOther: "This inventory was already sent.",
    closedKept: (n: number) => (n === 1 ? "This inventory was already sent. 1 item on this phone was not in it. Tap it to change it." : `This inventory was already sent. ${n} items on this phone were not in it. Tap one to change it.`),
    movedKept: (n: number) => (n === 1 ? "Someone else changed 1 item you entered. Tap it and pick the right number." : `Someone else changed ${n} items you entered. Tap each one and pick the right number.`),
    oldWeek: (day: string) => `This phone still had numbers for the week ending ${day}. That week is over, so they were not sent.`,
    ok: "OK",
    waiting: (n: number) => (n === 1 ? "1 item is saved on this phone. Your PIN sends it." : `${n} items are saved on this phone. Your PIN sends them.`),
    findHint: "English or Spanish both work.",
    whichHelp: "Found more, or made a mistake? Tap the one you want to change.",
    sendFirst: "Wait for this store’s items to send, then change store.",
    showAll: (n: number) => `Show all ${n}`,
  },
  es: {
    weekFor: "Este inventario es de la semana que termina el ",
    left: (n: number) => (n === 1 ? "1 falta" : `${n} faltan`),
    done: "Listo",
    next: "Sigue: ",
    leftInAll: (n: number) => (n === 1 ? "1 falta en total" : `${n} faltan en total`),
    checkSend: "Revisar y enviar",
    everyDone: "Todo está listo",
    of: (a: number, b: number) => `${a} de ${b}`,
    check: "Revisar",
    shelfHint: "Cuenta lo que hay en el estante",
    openOne: "¿Uno abierto? Qué tan lleno",
    less: "Uno menos",
    more: "Uno más",
    tapToType: "Toca para escribir un número",
    point: "Punto",
    closePad: "Cerrar el teclado",
    addNext: "Sumar y seguir",
    nowIs: "Ahora son ",
    addTo: "Sumar a lo que anotaste",
    addToNow: "Sumar a lo que tiene ahora",
    replace: "Cambiar lo que anotaste",
    replaceNow: "Cambiar lo que tiene ahora",
    leave: "Dejarlo como está",
    startOver: "Empezar de nuevo",
    wasLine: "Antes: ",
    typedLine: "Escribiste: ",
    changing: "Cambiando",
    sentLine: "Enviado: ",
    tapWhy: "Toca por qué cambia",
    changeSaved: "Cambio guardado",
    changedWas: "Cambiado, antes: ",
    onPhone: "Guardado en este teléfono",
    notSent: (what: string) => `No se envió. Escribiste ${what}`,
    noSignal: "Sin señal. Sigue, se guarda en este teléfono y se envía después.",
    noSignalSend: "Sin señal. Deja esta página abierta y se envía solo.",
    backItems: (n: number) => `Hay señal otra vez. ${n === 1 ? "Se envió" : "Se enviaron"} ${articulos(n)}.`,
    backSent: "Hay señal otra vez. Inventario enviado.",
    queuedTitle: "Guardado en este teléfono",
    queuedSub: "Deja esta página abierta. Se envía solo cuando haya señal.",
    thanks: (n: string) => (n ? `Gracias, ${n}. Tu gerente ya lo puede ver.` : "Gracias. Tu gerente ya lo puede ver."),
    store: "Tienda",
    sent: "Enviado",
    finished: "Terminado",
    items: "Artículos",
    nextInv: "Próximo inventario",
    openNow: "Ya está abierto",
    weekIn: (who: string | null, day: string) => `El inventario de esta semana ya se envió el ${day}${who ? `, lo hizo ${who}` : ""}. El próximo abre el lunes.`,
    closedByOther: "Este inventario ya se envió.",
    closedKept: (n: number) => (n === 1 ? "Este inventario ya se envió. 1 artículo de este teléfono no entró. Tócalo para cambiarlo." : `Este inventario ya se envió. ${n} artículos de este teléfono no entraron. Toca uno para cambiarlo.`),
    movedKept: (n: number) => (n === 1 ? "Alguien más cambió 1 artículo que anotaste. Tócalo y elige el número correcto." : `Alguien más cambió ${n} artículos que anotaste. Toca cada uno y elige el número correcto.`),
    oldWeek: (day: string) => `Este teléfono todavía tenía números de la semana que terminó el ${day}. Esa semana ya pasó y no se enviaron.`,
    ok: "OK",
    waiting: (n: number) => (n === 1 ? "Hay 1 artículo guardado en este teléfono. Se envía con tu PIN." : `Hay ${n} artículos guardados en este teléfono. Se envían con tu PIN.`),
    findHint: "Funciona en inglés o en español.",
    whichHelp: "¿Encontraste más, o hubo un error? Toca el que quieres cambiar.",
    sendFirst: "Espera a que se envíe lo de esta tienda y luego cambia de tienda.",
    showAll: (n: number) => `Ver los ${n}`,
  },
} as const satisfies Record<Lang, unknown>

export type CrewText = (typeof CREW_TEXT)[Lang]

/** "2 cases, 3 bags", in the item's own boxes and the page's language; none on the shelf said as that. */
export function sayValues(item: CrewCountItem, values: ReadonlyArray<number>, t: CountText): string {
  const parts = item.boxes.flatMap((b, i) => ((values[i] ?? 0) > 0 ? [`${sayNumber(values[i])} ${unitOf(item, b.label, values[i], t).toLowerCase()}`] : []))
  return parts.length ? parts.join(", ") : t.noneBtn
}

/** What a box's big number reads: what was typed, with the quarter beside it. */
export function sayTyped(typed: string, frac: number): string {
  const mark = FRACTIONS.find((f) => f.v === frac)?.label ?? ""
  return mark ? (typed && typed !== "0" ? typed : "") + mark : typed || fmt(0)
}

/** "4:38 pm" on this phone's clock. */
export function clock(at: number): string {
  return new Date(at).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }).toLowerCase()
}

/** The day after a "YYYY-MM-DD". */
export function dayAfter(day: string): string {
  const at = new Date(`${day}T12:00:00.000Z`)
  at.setUTCDate(at.getUTCDate() + 1)
  return at.toISOString().slice(0, 10)
}
