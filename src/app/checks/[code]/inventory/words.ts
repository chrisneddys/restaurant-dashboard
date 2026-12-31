import type { CrewCountItem } from "@/lib/checks/count-view"
import { sayNumber, unitOf } from "@/components/count-flow/numbers"
import type { CountText, Lang } from "@/components/count-flow/text"

/**
 * The words of the inventory screens themselves, beside the ones their pages
 * say too (`COUNT_TEXT`). Spanish as the kitchen says it.
 */
const items = (n: number) => (n === 1 ? "1 item" : `${n} items`)
const articulos = (n: number) => (n === 1 ? "1 artículo" : `${n} artículos`)
/** "Coke", "Coke and Sprite", "Coke, Sprite and Fanta". */
const listed = (names: string[], and: string) => (names.length > 1 ? `${names.slice(0, -1).join(", ")} ${and} ${names[names.length - 1]}` : (names[0] ?? ""))

export const CREW_TEXT = {
  en: {
    turn: (n: string) => (n ? `${n}, it’s your turn to do inventory.` : "Time to do inventory."),
    forWeek: (day: string) => `for the week ending ${day}`,
    nItems: items,
    seeList: "See the list",
    placeDone: (place: string) => `${place} done`,
    syrups: "Syrup boxes",
    flavors: (n: number) => `${n} flavors`,
    syrupHelp: "Count the boxes, even open ones",
    syrupNone: "Enter the boxes, or press Save again if there are none.",
    syrupLeft: (names: string[]) => `${listed(names, "and")}: none left? Press Save again.`,
    half: "Half a box",
    part: "Part of one",
    point: "Point",
    addIt: "Add it",
    farLess: "A lot less than last time.",
    farMore: "A lot more than last time.",
    farAsk: "Is it right?",
    askMore: "Ask for more",
    asked: "Asked",
    askedSay: "Your manager will see it",
    askFailed: "That didn’t go through. Try again when you have signal.",
    sendsAlone: "If you leave it here, it sends by itself.",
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
    less: "One less",
    more: "One more",
    tapToType: "Tap to type a number",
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
    turn: (n: string) => (n ? `${n}, te toca hacer el inventario.` : "Hay que hacer el inventario."),
    forWeek: (day: string) => `de la semana que termina el ${day}`,
    nItems: articulos,
    seeList: "Ver la lista",
    placeDone: (place: string) => `${place} listo`,
    syrups: "Cajas de jarabe",
    flavors: (n: number) => `${n} sabores`,
    syrupHelp: "Cuenta las cajas, también las abiertas",
    syrupNone: "Anota las cajas, o toca Guardar otra vez si no hay.",
    syrupLeft: (names: string[]) => `${listed(names, "y")}: ¿no queda? Toca Guardar otra vez.`,
    half: "Media caja",
    part: "Una parte",
    point: "Punto",
    addIt: "Sumar",
    farLess: "Mucho menos que la última vez.",
    farMore: "Mucho más que la última vez.",
    farAsk: "¿Está bien?",
    askMore: "Pedir más",
    asked: "Pedido",
    askedSay: "Tu gerente lo verá",
    askFailed: "No se envió. Intenta otra vez cuando haya señal.",
    sendsAlone: "Si la dejas así, se envía sola.",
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
    less: "Uno menos",
    more: "Uno más",
    tapToType: "Toca para escribir un número",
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

/** "4:38 pm", the stores' clock whatever the phone is set to. */
export function clock(at: number): string {
  return new Date(at).toLocaleTimeString("en-US", { timeZone: "America/Los_Angeles", hour: "numeric", minute: "2-digit" }).toLowerCase()
}

/** The day after a "YYYY-MM-DD". */
export function dayAfter(day: string): string {
  const at = new Date(`${day}T12:00:00.000Z`)
  at.setUTCDate(at.getUTCDate() + 1)
  return at.toISOString().slice(0, 10)
}
