import { bustTags, cached } from "@/lib/cache/cached"
import { logger } from "@/lib/logger"
import { prisma } from "@/lib/prisma"
import { stillAsks, type CheckChatMessage, type CheckChatRead, type OwnerCheckChat } from "./message-types"
import { bumpChecksGen } from "./state-gate"
import { isUniqueViolation } from "./setup"
import {
  addDays,
  CHECK_KINDS,
  CHECK_LABEL,
  dayToDb,
  dbToDay,
  offOn,
  todayLA,
  visibleDay,
  weekdayOf,
  WINDOW_SELECT,
  windowPhase,
  type CheckKindName,
  type CheckWindow,
} from "./time"
import { translateCheckMessage } from "./translate-message"

/**
 * The conversation inside a store check: one per store and check, carried on
 * day to day. Owners write from Store checks, crew from the check itself.
 *
 * The conversation is not public. The crew page's own view (`crew.ts`,
 * readable by anyone with the poster link) carries only a count; the words need
 * a crew pass or an owner's session. The one exception is an extra task: it is
 * a line on the list, so it is as readable as every other task.
 */

/** How far back a conversation is loaded. */
const HISTORY_DAYS = 30
/** Most messages one conversation loads, newest kept. */
const PER_THREAD = 60

type Store = { id: string; accountId: string }

const since = (now: Date) => new Date(now.getTime() - HISTORY_DAYS * 86_400_000)

const MESSAGE_SELECT = {
  id: true, storeId: true, kind: true, businessDate: true, fromOwner: true, userId: true, crewMemberId: true, authorName: true,
  text: true, lang: true, translation: true, itemId: true, itemText: true, itemTextEs: true, extra: true, photoRequired: true,
  photoKey: true, photoPurgedAt: true, createdAt: true,
} as const

type MessageRow = {
  id: string
  storeId: string
  kind: string
  businessDate: Date
  fromOwner: boolean
  userId: string | null
  crewMemberId: string | null
  authorName: string
  text: string
  lang: string | null
  translation: string | null
  itemId: string | null
  itemText: string | null
  itemTextEs: string | null
  extra: boolean
  photoRequired: boolean
  photoKey: string | null
  photoPurgedAt: Date | null
  createdAt: Date
}

type ReadRow = { storeId: string; kind: string; reader: string; readerName: string; seenTo: Date; readAt: Date }

export const ownerReader = (userId: string) => `u:${userId}`
export const crewReader = (crewMemberId: string) => `c:${crewMemberId}`

const readerOf = (m: Pick<MessageRow, "fromOwner" | "userId" | "crewMemberId">) =>
  m.fromOwner ? (m.userId ? ownerReader(m.userId) : "") : m.crewMemberId ? crewReader(m.crewMemberId) : ""

export function messageView(m: MessageRow, reader: string): CheckChatMessage {
  return {
    id: m.id,
    fromOwner: m.fromOwner,
    mine: readerOf(m) === reader,
    by: m.authorName,
    at: m.createdAt.getTime(),
    day: dbToDay(m.businessDate),
    text: m.text,
    lang: m.lang === "en" || m.lang === "es" ? m.lang : null,
    translation: m.translation,
    item: m.itemId ? { id: m.itemId, en: m.itemText ?? "", es: m.itemTextEs } : null,
    extra: m.extra,
    photoRequired: m.photoRequired,
    photo: Boolean(m.photoKey) && !m.photoPurgedAt,
    photoGone: Boolean(m.photoKey) && Boolean(m.photoPurgedAt),
  }
}

/** One conversation for one reader, from rows of any order. Owners' unread is crew's words, and the other way round. */
export function chatFrom(rows: MessageRow[], reads: ReadRow[], kind: CheckKindName, reader: string) {
  const owner = reader.startsWith("u:")
  const mine = reads.find((r) => r.reader === reader)
  const messages = rows
    .slice()
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || (a.id < b.id ? -1 : 1))
    .slice(-PER_THREAD)
    .map((m) => messageView(m, reader))
  const views: CheckChatRead[] = reads.map((r) => ({
    by: r.readerName,
    owner: r.reader.startsWith("u:"),
    me: r.reader === reader,
    seenTo: r.seenTo.getTime(),
    readAt: r.readAt.getTime(),
  }))
  return {
    kind,
    messages,
    reads: views,
    unread: messages.filter((m) => m.fromOwner !== owner && m.at > (mine?.seenTo.getTime() ?? 0)).length,
  }
}

/** Every conversation in the account, for one owner: one read of messages and one of who has seen what. */
export async function loadOwnerChats(opts: { accountId: string; userId: string; storeIds: string[]; now: Date }): Promise<OwnerCheckChat[]> {
  if (opts.storeIds.length === 0) return []
  const store = { accountId: opts.accountId }
  const [rows, reads] = await Promise.all([
    prisma.checkMessage.findMany({
      where: { storeId: { in: opts.storeIds }, store, deletedAt: null, createdAt: { gte: since(opts.now) } },
      select: MESSAGE_SELECT,
      orderBy: { createdAt: "desc" },
      take: PER_THREAD * CHECK_KINDS.length * opts.storeIds.length,
    }),
    prisma.checkMessageRead.findMany({
      where: { storeId: { in: opts.storeIds }, store },
      select: { storeId: true, kind: true, reader: true, readerName: true, seenTo: true, readAt: true },
    }),
  ])
  return opts.storeIds.flatMap((storeId) =>
    CHECK_KINDS.map((kind) => ({
      storeId,
      ...chatFrom(
        rows.filter((r) => r.storeId === storeId && r.kind === kind),
        reads.filter((r) => r.storeId === storeId && r.kind === kind),
        kind,
        ownerReader(opts.userId),
      ),
    })),
  )
}

/** The conversation of one check, for the crew member a pass names. */
export async function loadCrewChat(store: Store, kind: CheckKindName, crewMemberId: string, now: Date) {
  const where = { storeId: store.id, kind, store: { accountId: store.accountId } }
  const [rows, reads] = await Promise.all([
    prisma.checkMessage.findMany({
      where: { ...where, deletedAt: null, createdAt: { gte: since(now) } },
      select: MESSAGE_SELECT,
      orderBy: { createdAt: "desc" },
      take: PER_THREAD,
    }),
    prisma.checkMessageRead.findMany({
      where,
      select: { storeId: true, kind: true, reader: true, readerName: true, seenTo: true, readAt: true },
    }),
  ])
  return chatFrom(rows, reads, kind, crewReader(crewMemberId))
}

/**
 * What the public crew page may say about each conversation: how many of the
 * owner's messages for the check day on now no crew member has opened yet, and a mark that moves when
 * anything in it changes, so a phone holding a pass knows to ask again.
 */
export type ChatPulse = { fresh: number; mark: string }

export async function loadChatPulse(store: Store, now: Date, dayOf: Partial<Record<CheckKindName, string>>): Promise<Record<CheckKindName, ChatPulse>> {
  const where = { storeId: store.id, store: { accountId: store.accountId } }
  const [rows, reads] = await Promise.all([
    prisma.checkMessage.findMany({
      where: { ...where, createdAt: { gte: since(now) } },
      select: { id: true, kind: true, businessDate: true, fromOwner: true, createdAt: true, deletedAt: true, translation: true, photoPurgedAt: true },
      orderBy: { createdAt: "desc" },
      take: PER_THREAD * CHECK_KINDS.length,
    }),
    prisma.checkMessageRead.findMany({ where, select: { kind: true, reader: true, seenTo: true } }),
  ])
  const pulse = (kind: CheckKindName): ChatPulse => {
    const mine = rows.filter((r) => r.kind === kind)
    const seen = reads.filter((r) => r.kind === kind)
    const crewSeen = Math.max(0, ...seen.filter((r) => r.reader.startsWith("c:")).map((r) => r.seenTo.getTime()))
    return {
      fresh: mine.filter((m) => stillAsks({ fromOwner: m.fromOwner, day: dbToDay(m.businessDate) }, dayOf[kind] ?? todayLA(now)) && !m.deletedAt && m.createdAt.getTime() > crewSeen).length,
      mark: [
        mine[0]?.id ?? "",
        mine.length,
        mine.filter((m) => m.deletedAt).length,
        mine.filter((m) => m.translation).length,
        Math.max(0, ...seen.map((r) => r.seenTo.getTime())),
        seen.length,
      ].join("."),
    }
  }
  return Object.fromEntries(CHECK_KINDS.map((k) => [k, pulse(k)])) as Record<CheckKindName, ChatPulse>
}

/**
 * The day an owner's comment or extra task is for: the check crew are on or
 * will open next. A check already sent, closed or off that day moves it to
 * the next one, so nothing is written on a list nobody will see again.
 */
export async function nextCheckDay(store: Store, kind: CheckKindName, now: Date): Promise<string> {
  const today = todayLA(now)
  const where = { storeId: store.id, store: { accountId: store.accountId } }
  const from = dayToDb(addDays(today, -1))
  const [tpl, sent, closed] = await Promise.all([
    prisma.checkTemplate.findFirst({ where: { ...where, kind }, select: WINDOW_SELECT }),
    prisma.checkSubmission.findMany({ where: { ...where, kind, businessDate: { gte: from } }, select: { businessDate: true } }),
    prisma.checkClosure.findMany({ where: { ...where, businessDate: { gte: from } }, select: { businessDate: true } }),
  ])
  return tpl ? checkDayFor(tpl, new Set([...sent, ...closed].map((r) => dbToDay(r.businessDate))), now) : today
}

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"]

/** The day `nextCheckDay` found, said as the page says it: "tonight's Night check", "Saturday's Night check". */
export function writesToLabel(kind: CheckKindName, day: string, today: string): string {
  // A day already past is last night's Night check, still open after midnight.
  const when = day <= today ? (kind === "EVENING" ? "tonight's" : "today's") : day === addDays(today, 1) ? "tomorrow's" : `${WEEKDAYS[weekdayOf(day)]}'s`
  return `${when} ${CHECK_LABEL[kind].en} check`
}

/** `nextCheckDay` for a caller that already holds the hours and the days sent or closed. */
export function checkDayFor(tpl: CheckWindow, gone: Set<string>, now: Date): string {
  const today = todayLA(now)
  let day = visibleDay(tpl, now) ?? today
  for (let i = 0; i < 14; i++, day = addDays(day, 1)) {
    if (!gone.has(day) && !offOn(day, tpl) && windowPhase(day, tpl, now) !== "closed") return day
  }
  return today
}

export type NewMessage = {
  id: string
  store: Store
  kind: CheckKindName
  day: string
  from: { owner: true; userId: string; name: string } | { owner: false; crewMemberId: string; name: string }
  text: string
  item?: { id: string; en: string; es: string | null } | null
  extra?: boolean
  photoRequired?: boolean
  photo?: { key: string; type: string } | null
}

/**
 * The one place a message is written. Saves it and tells every phone and the
 * sidebar count. Sending is not reading: only a conversation on screen moves
 * how far someone has read (`markChatRead`). Sent again with the same id, it is
 * saved once, but announced and translated again in case the first try stopped
 * half way. `translate` is the slow part:
 * the caller runs it after the reply has gone out.
 */
export async function saveCheckMessage(m: NewMessage): Promise<{ message: CheckChatMessage; translate: () => Promise<void> }> {
  const reader = m.from.owner ? ownerReader(m.from.userId) : crewReader(m.from.crewMemberId)
  const again = async () => {
    const row = await prisma.checkMessage.findFirst({
      where: { id: m.id, storeId: m.store.id, store: { accountId: m.store.accountId } },
      select: MESSAGE_SELECT,
    })
    // Someone else's id, or another store's: never shown, never overwritten.
    if (!row || readerOf(row) !== reader) throw new Error("Message id already used")
    return row
  }
  let row: MessageRow
  try {
    row = await prisma.checkMessage.create({
      data: {
        id: m.id,
        storeId: m.store.id,
        kind: m.kind,
        businessDate: dayToDb(m.day),
        fromOwner: m.from.owner,
        userId: m.from.owner ? m.from.userId : null,
        crewMemberId: m.from.owner ? null : m.from.crewMemberId,
        authorName: m.from.name,
        text: m.text,
        itemId: m.item?.id ?? null,
        itemText: m.item?.en ?? null,
        itemTextEs: m.item?.es ?? null,
        extra: m.extra ?? false,
        photoRequired: Boolean(m.extra && m.photoRequired),
        photoKey: m.photo?.key ?? null,
        photoType: m.photo?.type ?? null,
      },
      select: MESSAGE_SELECT,
    })
  } catch (err) {
    if (!isUniqueViolation(err)) throw err
    row = await again()
  }
  await chatChanged(m.store.accountId)
  return {
    message: messageView(row, reader),
    translate: async () => {
      if (!m.text || row.lang) return
      try {
        const r = await translateCheckMessage(m.text, m.from.owner ? m.from.userId : null)
        if (!r) return
        await prisma.checkMessage.update({ where: { id: row.id }, data: { lang: r.lang, translation: r.translation } })
        await bumpChecksGen()
      } catch (err) {
        logger.error("[checks.messages] translation failed", err)
      }
    },
  }
}

/** Marks a conversation read up to `seenTo`. Only ever moves forward. */
export async function markChatRead(
  r: { store: Store; kind: CheckKindName; reader: string; name: string; seenTo: Date },
): Promise<void> {
  const key = { storeId: r.store.id, kind: r.kind, reader: r.reader }
  const seen = { seenTo: r.seenTo, readAt: new Date(), readerName: r.name }
  // Guarded on `seenTo`, so two phones reading at once cannot move it back.
  const { count: ahead } = await prisma.checkMessageRead.updateMany({
    where: { ...key, seenTo: { lt: r.seenTo }, store: { accountId: r.store.accountId } },
    data: seen,
  })
  const moved = ahead || (await prisma.checkMessageRead.createMany({ data: [{ ...key, ...seen }], skipDuplicates: true })).count
  if (moved > 0) await chatChanged(r.store.accountId)
}

const unreadTag = (accountId: string) => `check-messages:${accountId}`

/** Every crew phone's next refresh, the Today page and the sidebar count. */
export async function chatChanged(accountId: string): Promise<void> {
  await Promise.all([bumpChecksGen(), bustTags([unreadTag(accountId)])])
}

export type UnreadChats = {
  count: number
  /** The newest message this owner has not seen. */
  latest: { storeId: string; store: string; kind: CheckKindName; by: string; text: string } | null
}

/** What crew wrote that this owner has not opened, for the sidebar, the phone's More page and Overview. */
export async function loadUnreadChats(opts: { accountId: string; userId: string }): Promise<UnreadChats> {
  return cached(`checks:unread:${opts.accountId}:${opts.userId}`, 60, [unreadTag(opts.accountId)], async () => {
    const rows = await prisma.$queryRaw<Array<{ storeId: string; store: string; kind: CheckKindName; by: string; text: string; count: number }>>`
      SELECT m."storeId", s.name AS store, m.kind::text AS kind, m."authorName" AS by,
             CASE WHEN m.lang = 'es' THEN coalesce(m.translation, m.text) ELSE m.text END AS text,
             (count(*) OVER ())::int AS count
      FROM "CheckMessage" m
      JOIN "Store" s ON s.id = m."storeId" AND s."accountId" = ${opts.accountId} AND s."isActive" = true
      LEFT JOIN "CheckMessageRead" r ON r."storeId" = m."storeId" AND r.kind = m.kind AND r.reader = ${ownerReader(opts.userId)}
      WHERE NOT m."fromOwner" AND m."deletedAt" IS NULL AND m."createdAt" >= ${since(new Date())}
        AND (r."seenTo" IS NULL OR m."createdAt" > r."seenTo")
      ORDER BY m."createdAt" DESC
      LIMIT 1`
    const top = rows[0]
    return top
      ? { count: top.count, latest: { storeId: top.storeId, store: top.store, kind: top.kind, by: top.by, text: top.text } }
      : { count: 0, latest: null }
  })
}
