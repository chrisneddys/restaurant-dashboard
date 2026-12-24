"use client"

import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from "react"
import { useRouter } from "next/navigation"
import { newMessageId, type CheckChatMessage, type OwnerCheckChat } from "@/lib/checks/message-types"
import { shrinkPhoto } from "@/lib/checks/shrink-photo"
import type { TodayData } from "@/lib/counter/adapters/checks"
import { publishUnread } from "@/lib/counter/unread-chats"
import type { Kind } from "./view"

/**
 * The conversations on Store checks Today. What the server sent, with this
 * owner's own taps on top: a message shows the moment it is sent, keeps its id
 * when it is sent again (so it is saved once), and a conversation is read the
 * moment it is on screen.
 */

const URL_ = "/api/checks/messages"

/** What the composer hands over. */
export type Draft = {
  storeId: string
  kind: Kind
  /** The check day it is for (`writesTo`). */
  day: string
  text: string
  item?: { id: string; en: string } | null
  extra?: boolean
  photoRequired?: boolean
  photo?: File | null
  everyStore?: boolean
}

/** A message as drawn: the server's, or one of ours still on its way. */
export type ChatLine = CheckChatMessage & { state?: "sending" | "failed"; error?: string; photoUrl?: string }
export type LiveChat = Omit<OwnerCheckChat, "messages"> & { messages: ChatLine[] }

type Mine = { draft: Draft; line: ChatLine }
const keyOf = (storeId: string, kind: string) => `${storeId}:${kind}`

async function post(id: string, d: Draft): Promise<CheckChatMessage> {
  const form = new FormData()
  form.set("id", id)
  form.set("storeId", d.storeId)
  form.set("kind", d.kind)
  form.set("text", d.text)
  if (d.item) form.set("itemId", d.item.id)
  if (d.extra) form.set("extra", "1")
  if (d.photoRequired) form.set("photoRequired", "1")
  if (d.everyStore) form.set("everyStore", "1")
  if (d.photo) {
    const [full, thumb] = await Promise.all([shrinkPhoto(d.photo), shrinkPhoto(d.photo, 640)])
    form.set("photo", new File([full], "photo.jpg", { type: full.type || "image/jpeg" }))
    form.set("thumb", new File([thumb], "thumb.jpg", { type: thumb.type || "image/jpeg" }))
  }
  const res = await fetch(URL_, { method: "POST", body: form })
  const body = (await res.json().catch(() => null)) as { message?: CheckChatMessage; error?: string } | null
  if (!res.ok || !body?.message) throw new Error(body?.error ?? "")
  return body.message
}

/** All it reads of what the server sent, so History can hold the conversations too. */
type ChatSource = { stores: Array<Pick<TodayData["stores"][number], "chats">> }

export function useChats(data: ChatSource, /** False while `data` is an older copy: its count of unread is not told to the menu. */ fresh = true) {
  const [server, setServer] = useState(() => ({ from: data, chats: data.stores.flatMap((s) => s.chats) }))
  // Fresh figures from the page replace what the light read fetched.
  if (server.from !== data) setServer({ from: data, chats: data.stores.flatMap((s) => s.chats) })
  const [mine, setMine] = useState<Record<string, Mine>>({})
  const [gone, setGone] = useState<ReadonlySet<string>>(() => new Set())
  const [seen, setSeen] = useState<Record<string, number>>({})
  const [problem, setProblem] = useState<{ id: string; text: string } | null>(null)

  const refresh = useCallback(async () => {
    try {
      const res = await fetch(URL_, { cache: "no-store" })
      if (!res.ok) return
      const { chats } = (await res.json()) as { chats: OwnerCheckChat[] }
      setServer((s) => ({ ...s, chats }))
    } catch {}
  }, [])

  const chats = useMemo(() => {
    const out = new Map<string, LiveChat>()
    for (const c of server.chats) {
      const key = keyOf(c.storeId, c.kind)
      const saved = new Set(c.messages.map((m) => m.id))
      const messages: ChatLine[] = [
        // The photo just picked stays on screen instead of loading again.
        ...c.messages.map((m) => (mine[m.id]?.line.photoUrl ? { ...m, photoUrl: mine[m.id].line.photoUrl } : m)),
        ...Object.values(mine).flatMap((m) => (m.draft.storeId === c.storeId && m.draft.kind === c.kind && !saved.has(m.line.id) ? [m.line] : [])),
      ].filter((m) => !gone.has(m.id))
      const upTo = seen[key]
      out.set(key, {
        ...c,
        messages,
        unread: upTo === undefined ? c.unread : Math.min(c.unread, c.messages.filter((m) => !m.fromOwner && m.at > upTo).length),
      })
    }
    return out
  }, [server.chats, mine, gone, seen])

  const deliver = useCallback(
    async (id: string, draft: Draft) => {
      try {
        const message = await post(id, draft)
        setMine((m) => (m[id] ? { ...m, [id]: { draft, line: { ...message, photoUrl: m[id].line.photoUrl } } } : m))
        // The other stores' copies were made on the server.
        if (draft.everyStore) void refresh()
      } catch (err) {
        const error = err instanceof Error && err.message && !/fetch|network|load failed/i.test(err.message) ? err.message : undefined
        setMine((m) => (m[id] ? { ...m, [id]: { draft, line: { ...m[id].line, state: "failed", error } } } : m))
      }
    },
    [refresh],
  )

  const send = useCallback(
    (draft: Draft) => {
      const id = newMessageId()
      const line: ChatLine = {
        id, fromOwner: true, mine: true, by: "You", at: Date.now(), day: draft.day, text: draft.text, lang: null, translation: null,
        item: draft.item ? { ...draft.item, es: null } : null, extra: Boolean(draft.extra), photoRequired: Boolean(draft.photoRequired),
        photo: Boolean(draft.photo), photoGone: false, state: "sending", photoUrl: draft.photo ? window.URL.createObjectURL(draft.photo) : undefined,
      }
      setMine((m) => ({ ...m, [id]: { draft, line } }))
      void deliver(id, draft)
      return id
    },
    [deliver],
  )

  /** Sends a failed one again under the same id, so one that did get through is not saved twice. */
  const retry = (id: string) => {
    const m = mine[id]
    if (!m) return
    setMine((x) => ({ ...x, [id]: { ...m, line: { ...m.line, state: "sending", error: undefined } } }))
    void deliver(id, m.draft)
  }

  /** Takes a message back: off the screen now, back on it if the server says no. */
  const unsend = async (id: string) => {
    setProblem(null)
    setGone((g) => new Set(g).add(id))
    // One the server turned down was never saved. One that lost its answer may have been.
    if (mine[id]?.line.state === "failed" && mine[id].line.error) return
    let text = "That didn’t come off. Try again."
    try {
      const res = await fetch(`${URL_}?id=${id}`, { method: "DELETE" })
      if (res.ok || res.status === 404) return
      text = ((await res.json().catch(() => null)) as { error?: string } | null)?.error ?? text
    } catch {}
    setGone((g) => new Set([...g].filter((x) => x !== id)))
    setProblem({ id, text })
  }

  const telling = useRef<Record<string, number>>({})
  const markRead = useCallback(async (storeId: string, kind: Kind, seenTo: number) => {
    const key = keyOf(storeId, kind)
    const was = telling.current[key] ?? 0
    if (was >= seenTo) return
    telling.current[key] = seenTo
    setSeen((s) => ({ ...s, [key]: seenTo }))
    try {
      const res = await fetch(URL_, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ storeId, kind, seenTo }) })
      if (res.ok) return
    } catch {}
    // Said again the next time the conversation is on screen.
    telling.current[key] = was
  }, [])

  const unread = [...chats.values()].reduce((n, c) => n + c.unread, 0)
  useEffect(() => {
    if (fresh) publishUnread(unread)
  }, [unread, server, fresh])

  const chatOf = (storeId: string, kind: Kind): LiveChat => chats.get(keyOf(storeId, kind)) ?? { storeId, kind, messages: [], reads: [], unread: 0 }
  return { chatOf, send, retry, unsend, markRead, refresh, problem, sentHere: (id: string) => id in mine }
}

export type Chats = ReturnType<typeof useChats>

/** How often the page asks whether any check changed, and how often while a conversation is open. */
const POLL_MS = 30_000
const CHAT_POLL_MS = 10_000

/**
 * Crew ticks, submits and messages show without a reload: while the page is on
 * screen it asks /api/checks/changes (one Redis read, no database), and only
 * when the answer moved reads the messages (`onChange`, light) and the page's
 * figures. Nothing while the tab is hidden; one ask straight away when it
 * comes back.
 */
export function useCheckChanges(onChange: () => void, chatting: boolean) {
  const router = useRouter()
  const seen = useRef<number | null>(null)
  const ask = useEffectEvent(async () => {
    try {
      const res = await fetch("/api/checks/changes", { cache: "no-store" })
      if (!res.ok) return
      const { gen } = (await res.json()) as { gen: number | null }
      if (gen === null) return
      if (seen.current !== null && gen !== seen.current) {
        onChange()
        router.refresh()
      }
      seen.current = gen
    } catch {}
  })
  useEffect(() => {
    let id: number | undefined
    const stop = () => window.clearInterval(id)
    const start = () => {
      stop()
      if (document.hidden) return
      void ask()
      id = window.setInterval(() => void ask(), chatting ? CHAT_POLL_MS : POLL_MS)
    }
    start()
    document.addEventListener("visibilitychange", start)
    return () => {
      stop()
      document.removeEventListener("visibilitychange", start)
    }
  }, [chatting])
}
