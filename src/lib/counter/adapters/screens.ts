import { shortStoreName } from "@/lib/checks/names"
import { getAccountStores } from "@/lib/account-stores"
import { prisma } from "@/lib/prisma"
import { seenAt } from "@/lib/screens/tv-cache"
import { liveTvs, pushConfig } from "@/lib/screens/push"
import { activeTime, compareVersions, screenMediaUrl, screenState, storeOffsetMinutes, tvVersions, PLAYER_VERSION, type ScreenState } from "@/lib/screens/core"
import { tvTag } from "@/lib/screens/events"
import { loadRegisterFacts } from "@/lib/counter/adapters/screen-register"
import { priceChangesSince, sellingNow, type PriceChange, type RegisterFacts } from "@/lib/counter/screen-watch"
import { money, plural } from "@/lib/counter/format"
import { shortDay } from "@/lib/counter/when"
import { logger } from "@/lib/logger"
import { classify, guardSection, lazy, type StreamedSections } from "./types"
import type { SectionData } from "@/lib/counter/section-data"

/**
 * Screens: every TV and picture in the account, in one load.
 *
 * The page switches between stores (each store is a workspace) without a
 * new query: the reads below run once, in parallel, for the whole
 * account, and the client narrows them to the store picked (query rules:
 * load once for the widest span, per-store views filter it).
 *
 * Tenancy: every read is filtered by `accountId`, passed in by the page from
 * the session. Store-owned rows are also on the account through `accountId`.
 */

export type SlideRow = { mediaId: string; seconds: number }

/** Different pictures for part of the week. `days` has bit 0 for Sunday; minutes are store time. */
export type TimeRow = { id: string; name: string; days: number; start: number; end: number; slides: SlideRow[] }

export type ScreenRow = {
  id: string
  name: string
  storeId: string
  /** What it shows outside every window. */
  slides: SlideRow[]
  times: TimeRow[]
  /** The window on now, worked out on the server so the page draws the same everywhere. */
  onNow: string | null
  device: string | null
  state: ScreenState
  lastSeenAt: string | null
  /** What it runs, from its label; null on an app from before the TVs reported it. */
  app: string | null
  player: string | null
  /** A player that didn't start on this TV; it waits for the next one. */
  skipped: string | null
  /** Its last updates, newest first. */
  history: { at: string; app: string | null; player: string | null }[]
}

export type MediaRow = {
  id: string
  name: string
  /** Null: every store can use it (every picture uploaded since the board; older ones may be one store's). */
  storeId: string | null
  /** The small copy. The TV loads the full picture. */
  url: string
  width: number | null
  height: number | null
  /** How many screens have it. */
  screens: number
}

/**
 * Something wrong on a menu board that nobody would see from here: a menu
 * price that changed after the picture went up, or a TV dark while its store
 * is selling. Worded here once; the Screens page and Overview both show it.
 */
export type ScreenWarning = {
  key: string
  kind: "prices" | "off"
  storeId: string
  /** The TV to open to fix it. */
  screenId: string
  what: string
  why: string
  /** The store day of the newest price change, or the TV's last check-in. */
  since: string
}

export type ScreensData = {
  warnings: ScreenWarning[]
  stores: { id: string; name: string }[]
  screens: ScreenRow[]
  media: MediaRow[]
  /** The deployed player, and the newest app any TV reports (the server has no other record of the package). */
  latest: { player: string; app: string | null }
}

/** Update history kept per TV on the tab. */
const HISTORY_SHOWN = 5

export type ScreensSections = { screens: SectionData<ScreensData> }

export async function loadScreens(accountId: string): Promise<ScreensData> {
  const [stores, screens, media, updates] = await Promise.all([
    getAccountStores(accountId),
    prisma.screen.findMany({
      where: { accountId },
      orderBy: [{ pairedAt: "asc" }],
      select: {
        id: true,
        name: true,
        storeId: true,
        device: true,
        lastSeenAt: true,
        tokenHash: true,
        // The playlist ids only; the slides of every playlist come from the one read below.
        // (Nesting `playlist.slides` here made Prisma run a playlist read and a slide
        // read for the screens, and the same pair again for their time windows.)
        playlistId: true,
        times: {
          orderBy: { createdAt: "asc" },
          select: { id: true, name: true, days: true, startMinute: true, endMinute: true, playlistId: true },
        },
      },
    }),
    prisma.screenMedia.findMany({
      where: { accountId },
      orderBy: { createdAt: "desc" },
      select: { id: true, name: true, storeId: true, blobKey: true, width: true, height: true, createdAt: true },
    }),
    // The TVs tab's history: a TV records one when its app or player moves (data.ts), so this stays small.
    prisma.screenEvent.findMany({
      where: { accountId, kind: "updated" },
      orderBy: { at: "desc" },
      take: 100,
      select: { tv: true, at: true, device: true },
    }),
  ])
  const playlistIds = [...new Set(screens.flatMap((s) => [s.playlistId, ...s.times.map((t) => t.playlistId)]).filter((id): id is string => !!id))]
  const slideRows = playlistIds.length
    ? await prisma.screenSlide.findMany({
        where: { playlistId: { in: playlistIds }, playlist: { accountId } },
        orderBy: [{ playlistId: "asc" }, { position: "asc" }],
        select: { playlistId: true, mediaId: true, seconds: true },
      })
    : []
  const slidesOf = new Map<string, SlideRow[]>()
  for (const r of slideRows) {
    const list = slidesOf.get(r.playlistId) ?? []
    list.push({ mediaId: r.mediaId, seconds: r.seconds })
    slidesOf.set(r.playlistId, list)
  }
  const slidesFor = (playlistId: string | null): SlideRow[] => (playlistId ? (slidesOf.get(playlistId) ?? []) : [])

  const historyOf = new Map<string, ScreenRow["history"]>()
  for (const e of updates) {
    const list = historyOf.get(e.tv) ?? []
    if (list.length < HISTORY_SHOWN) list.push({ at: e.at.toISOString(), ...pick(tvVersions(e.device)) })
    historyOf.set(e.tv, list)
  }

  // A TV served from Redis notes its check-in there, not on the row; take the later of the two.
  // On: its Pusher socket is open now (the player is running and online), or
  // failing that it checked in lately. A TV with a socket writes no check-in
  // time (see savedContentFor), so the socket is read first.
  const hashes = screens.map((s) => s.tokenHash)
  const now = new Date()
  const wallClock = (at: Date) => new Date(at.getTime() + storeOffsetMinutes(at) * 60_000)
  const local = wallClock(now)
  const uploadedAt = new Map(media.map((m) => [m.id, m.createdAt]))
  const shownUploads = slideRows.flatMap((r) => uploadedAt.get(r.mediaId)?.getTime() ?? [])
  const [seen, live, register] = await Promise.all([
    seenAt(hashes),
    liveTvs(hashes),
    loadRegisterFacts({
      accountId,
      storeIds: [...new Set(screens.map((s) => s.storeId))],
      oldestUpload: shownUploads.length ? wallClock(new Date(Math.min(...shownUploads))) : null,
      localNow: local,
    }).catch((err): RegisterFacts => {
      // The TVs and pictures still load; only the two warnings are left out.
      logger.error("[screens.watch] register read failed", err)
      return { prices: [], pricesFrom: null, hours: [] }
    }),
  ])
  const lastSeen = (s: { tokenHash: string; lastSeenAt: Date | null }) => {
    if (live?.has(s.tokenHash)) return now
    const r = seen.get(s.tokenHash)
    return r && (!s.lastSeenAt || r > s.lastSeenAt) ? r : s.lastSeenAt
  }

  const day = local.getUTCDay()
  const minute = local.getUTCHours() * 60 + local.getUTCMinutes()
  const used = new Map<string, number>()
  const names = new Map(stores.map((s) => [s.id, shortStoreName(s.name)]))
  const storeName = (id: string) => names.get(id) ?? "Store"
  const rows = screens.map((s): ScreenRow => {
    const slides = slidesFor(s.playlistId)
    const times = s.times.map((t) => ({ id: t.id, name: t.name, days: t.days, start: t.startMinute, end: t.endMinute, slides: slidesFor(t.playlistId) }))
    for (const m of new Set([slides, ...times.map((t) => t.slides)].flat().map((x) => x.mediaId))) used.set(m, (used.get(m) ?? 0) + 1)
    return {
      id: s.id,
      name: s.name,
      storeId: s.storeId,
      slides,
      times,
      onNow: activeTime(times.filter((t) => t.slides.length > 0), day, minute)?.id ?? null,
      device: s.device,
      state: screenState(lastSeen(s), now),
      lastSeenAt: lastSeen(s)?.toISOString() ?? null,
      ...tvVersions(s.device),
      history: historyOf.get(tvTag(s.tokenHash)) ?? [],
    }
  })
  const warnings = [
    // Pusher is on but did not answer: a TV on its socket writes no check-in, so nothing can be called dark.
    ...(live === null && pushConfig() ? [] : offWarnings(rows, register, local, now, storeName)),
    ...priceWarnings(rows, register, new Map(media.map((m) => [m.id, wallClock(m.createdAt).toISOString().slice(0, 10)])), storeName),
  ]
  const apps = rows.map((r) => r.app).filter((a): a is string => a !== null)

  return {
    stores: stores.map((s) => ({ id: s.id, name: shortStoreName(s.name) })),
    warnings,
    // Left, Middle, Right, the way they hang; anything else after, oldest first.
    screens: rows.sort((a, b) => spotOrder(a.name) - spotOrder(b.name)),
    latest: { player: PLAYER_VERSION, app: apps.length ? apps.reduce((a, b) => (compareVersions(a, b) >= 0 ? a : b)) : null },
    media: media.map((m) => ({
      id: m.id,
      name: m.name,
      storeId: m.storeId,
      url: `${screenMediaUrl(m.blobKey)}?small=1`,
      width: m.width,
      height: m.height,
      screens: used.get(m.id) ?? 0,
    })),
  }
}

/**
 * Not heard from for this long before it is said, so a restart is not. A TV on
 * Pusher's socket writes no check-in while it is on, so its last one can be
 * hours old: that is why the warning never says when it went off.
 */
const OFF_FOR_MS = 20 * 60_000
/** Items named in one warning before "and N more". */
const ITEMS_NAMED = 3

function offWarnings(rows: ScreenRow[], register: RegisterFacts, local: Date, now: Date, storeName: (id: string) => string): ScreenWarning[] {
  const today = local.toISOString().slice(0, 10)
  return rows.flatMap((s): ScreenWarning[] => {
    if (s.state !== "off" || !s.lastSeenAt) return []
    const last = new Date(s.lastSeenAt)
    if (now.getTime() - last.getTime() < OFF_FOR_MS) return []
    if (!sellingNow(register.hours, s.storeId, today, local.getUTCHours())) return []
    return [{
      key: `off:${s.id}`,
      kind: "off",
      storeId: s.storeId,
      screenId: s.id,
      what: `${storeName(s.storeId)}, ${s.name} TV is off while the store is open`,
      why: "Check power, then Wi-Fi.",
      since: s.lastSeenAt,
    }]
  })
}

/** One warning per store and picture, however many of its TVs show it. */
function priceWarnings(rows: ScreenRow[], register: RegisterFacts, uploadedOn: Map<string, string>, storeName: (id: string) => string): ScreenWarning[] {
  const shown = new Map<string, { storeId: string; mediaId: string; tvs: ScreenRow[] }>()
  for (const s of rows) {
    for (const mediaId of new Set([s.slides, ...s.times.map((t) => t.slides)].flat().map((x) => x.mediaId))) {
      const key = `${s.storeId}:${mediaId}`
      const e = shown.get(key) ?? { storeId: s.storeId, mediaId, tvs: [] }
      e.tvs.push(s)
      shown.set(key, e)
    }
  }
  return [...shown].flatMap(([key, { storeId, mediaId, tvs }]): ScreenWarning[] => {
    const day = uploadedOn.get(mediaId)
    const from = day && register.pricesFrom && day < register.pricesFrom ? register.pricesFrom : day
    const changes = from ? priceChangesSince(register.prices, storeId, from) : []
    if (!day || changes.length === 0) return []
    return [{
      key: `prices:${key}`,
      kind: "prices",
      storeId,
      screenId: tvs[0].id,
      what: `${storeName(storeId)}, ${tvs.map((t) => t.name).join(" and ")}: ${plural(changes.length, "menu price")} changed since the picture went up`,
      why: `${changeWords(changes)}. The picture is from ${shortDay(day)}. If it shows an old price, put up a new one.`,
      since: changes[0].since,
    }]
  })
}

function changeWords(changes: PriceChange[]): string {
  const said = changes.slice(0, ITEMS_NAMED).map((c) => `${c.item} was ${money(c.was, { cents: true })}, now ${money(c.now, { cents: true })}`)
  const more = changes.length - ITEMS_NAMED
  return said.join("; ") + (more > 0 ? `; and ${more} more` : "")
}

function pick(v: { app: string | null; player: string | null }) {
  return { app: v.app, player: v.player }
}

/** Pure, for the test: where a screen's name puts it in its row. */
function spotOrder(name: string): number {
  const i = ["left", "middle", "right"].findIndex((s) => name.toLowerCase().includes(s))
  return i === -1 ? 3 : i
}

export function getScreensSectionPromises(opts: { accountId: string }): StreamedSections<ScreensSections> {
  return {
    screens: lazy(() =>
      guardSection(
        classify(() => loadScreens(opts.accountId), {
          retryAction: "screens",
          isEmpty: (d) => d.stores.length === 0,
          emptyReason: "no_stores",
        }),
        "screens",
      ),
    ),
  }
}
