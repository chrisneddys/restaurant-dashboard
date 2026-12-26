import type { CheckKindName } from "./time"

/**
 * The shapes of a check's conversation, shared by the crew page, the owner's
 * pages and the routes. No server imports: both clients load this file.
 */

export const MAX_MESSAGE_CHARS = 500
/** An extra task is a line on the crew's list, so it stays short. */
export const MAX_EXTRA_TASK_CHARS = 140
/** Header the crew page sends its pass in: never a URL, which would end up in logs. */
export const CREW_PASS_HEADER = "x-crew-pass"

export type CheckChatMessage = {
  id: string
  fromOwner: boolean
  /** The reader wrote it. */
  mine: boolean
  by: string
  /** Epoch ms. */
  at: number
  /** The check day it was written for, "YYYY-MM-DD". */
  day: string
  text: string
  lang: "en" | "es" | null
  /** The text in the other language, once translated. */
  translation: string | null
  /** The task it is about. */
  item: { id: string; en: string; es: string | null } | null
  /** A task to do on `day` only. On that day's list its item id is this message's id. */
  extra: boolean
  photoRequired: boolean
  photo: boolean
  /** It had a photo, since deleted to save space. */
  photoGone: boolean
}

/** How far someone has read. */
export type CheckChatRead = { by: string; owner: boolean; me: boolean; seenTo: number; readAt: number }

export type CheckChat = {
  kind: CheckKindName
  /** Oldest first. */
  messages: CheckChatMessage[]
  reads: CheckChatRead[]
  /** Messages from the other side the reader has not seen. */
  unread: number
}

export type OwnerCheckChat = CheckChat & { storeId: string }

/**
 * What the owner writes to crew is about one day's check, and stops asking when
 * that day is over, read or not (owner, 2026-12-26: Thursday's "2 more trays"
 * was still up on Saturday, so crew would have prepped extra). It is never new
 * after that; it folds under "Earlier messages".
 */
export const stillAsks = (m: Pick<CheckChatMessage, "fromOwner" | "day">, day: string) => m.fromOwner && m.day >= day

/** A new message id, made where it is written, so sending it twice saves it once. */
export function newMessageId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(12))
  return `m${[...bytes].map((b) => b.toString(16).padStart(2, "0")).join("")}`
}

export function isMessageId(id: string): boolean {
  return /^m[0-9a-f]{24}$/.test(id)
}

/** The words to show a reader of `lang`: the translation when the message is in the other language. */
export function messageText(m: Pick<CheckChatMessage, "text" | "lang" | "translation">, lang: "en" | "es"): { text: string; translated: boolean } {
  return m.lang && m.lang !== lang && m.translation ? { text: m.translation, translated: true } : { text: m.text, translated: false }
}

/**
 * A conversation as it opens: the check day on screen, not everything ever
 * said. Messages stand under the day they are for, and `earlier` is how many of
 * the first ones fold away. `keep` names one that must show whatever its day
 * (crew's words the owner has not read yet, or one that came in while the
 * conversation was open): it and all
 * after it stay, so an answer never loses its question.
 */
export function openOn<M extends Pick<CheckChatMessage, "day" | "at">>(messages: readonly M[], day: string, keep: (m: M) => boolean = () => false): { list: M[]; earlier: number } {
  const list = messages.toSorted((a, b) => (a.day === b.day ? a.at - b.at : a.day < b.day ? -1 : 1))
  const from = list.findIndex((m) => m.day >= day || keep(m))
  return { list, earlier: from === -1 ? list.length : from }
}

const LA = "America/Los_Angeles"

/** The time over a message, with the weekday when it was written on another day than the one it is for. */
export function sentAt(m: Pick<CheckChatMessage, "at" | "day">, locale: "en-US" | "es-US" = "en-US"): string {
  const time = new Date(m.at).toLocaleTimeString("en-US", { timeZone: LA, hour: "numeric", minute: "2-digit" }).toLowerCase()
  // A night check runs past midnight: until 6 am it is still that night.
  const on = new Date(m.at - 6 * 3_600_000).toLocaleDateString("en-CA", { timeZone: LA })
  if (on === m.day || new Date(m.at).toLocaleDateString("en-CA", { timeZone: LA }) === m.day) return time
  return `${new Date(m.at).toLocaleDateString(locale, { timeZone: LA, weekday: "short" })} ${time}`
}

/** "Thu Dec 24" for a check day. */
export const dayDate = (day: string, locale: "en-US" | "es-US" = "en-US") =>
  new Date(`${day}T12:00:00Z`).toLocaleDateString(locale, { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" }).replace(",", "")

/** Whole days from `day` to `today`; negative for a day still to come. */
export const daysBack = (day: string, today: string) => Math.round((Date.parse(today) - Date.parse(day)) / 86_400_000)

/** The section the owner's extra tasks for one day are on, named here so a page can show one before the server answers. */
export const extraSectionName = (kind: CheckKindName) =>
  kind === "EVENING" ? { en: "Tonight only", es: "Solo esta noche" } : { en: "Today only", es: "Solo hoy" }
