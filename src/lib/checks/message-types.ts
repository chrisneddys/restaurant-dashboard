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

/** The section the owner's extra tasks for one day are on, named here so a page can show one before the server answers. */
export const extraSectionName = (kind: CheckKindName) =>
  kind === "EVENING" ? { en: "Tonight only", es: "Solo esta noche" } : { en: "Today only", es: "Solo hoy" }
