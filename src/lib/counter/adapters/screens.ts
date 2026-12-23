import { shortStoreName } from "@/lib/checks/names"
import { getAccountStores } from "@/lib/account-stores"
import { prisma } from "@/lib/prisma"
import { seenAt } from "@/lib/screens/tv-cache"
import { liveTvs } from "@/lib/screens/push"
import { activeTime, compareVersions, screenMediaUrl, screenState, storeOffsetMinutes, tvVersions, PLAYER_VERSION, type ScreenState } from "@/lib/screens/core"
import { tvTag } from "@/lib/screens/events"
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

export type ScreensData = {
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
      select: { id: true, name: true, storeId: true, blobKey: true, width: true, height: true },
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
  const [seen, live] = await Promise.all([seenAt(hashes), liveTvs(hashes)])
  const now = new Date()
  const lastSeen = (s: { tokenHash: string; lastSeenAt: Date | null }) => {
    if (live?.has(s.tokenHash)) return now
    const r = seen.get(s.tokenHash)
    return r && (!s.lastSeenAt || r > s.lastSeenAt) ? r : s.lastSeenAt
  }

  const local = new Date(now.getTime() + storeOffsetMinutes(now) * 60_000)
  const day = local.getUTCDay()
  const minute = local.getUTCHours() * 60 + local.getUTCMinutes()
  const used = new Map<string, number>()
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
  const apps = rows.map((r) => r.app).filter((a): a is string => a !== null)

  return {
    stores: stores.map((s) => ({ id: s.id, name: shortStoreName(s.name) })),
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
