import { prisma } from "@/lib/prisma"
import { pairLink, qrRows } from "./pair-link"
import { tvIsLive, tvPush } from "./push"
import { noteCodeShown, tvTag } from "./events"
import { noteSeen, readTv, saveTv } from "./tv-cache"
import {
  PAIR_CODE_TTL_MS,
  PLAYER_VERSION,
  SEEN_WRITE_EVERY_MS,
  SEEN_NOTE_EVERY_MS,
  newPairCode,
  playlistVersion,
  tvVersions,
  drawsFullHd,
  screenMediaUrl,
  storeOffsetMinutes,
  type TimeWindow,
} from "./core"

/**
 * The TV's side of Screens: ask for a code, then ask what to play. Both are
 * reached only with the TV's own token hash, never an account or store id the
 * TV could make up.
 */

export type TvSlide = { id: string; url: string; seconds: number; name: string }
export type TvTime = TimeWindow & { id: string; slides: TvSlide[] }

/** Where the TV listens for "something changed", or null when push is off. */
type TvPushInfo = { key: string; cluster: string; channel: string } | null

export type TvContent =
  | { paired: false; code: string; expiresAt: string; player: string; /** The pairing link as rows of 0 and 1. */ qr: string[]; push: TvPushInfo }
  | {
      paired: true
      player: string
      push: TvPushInfo
      screen: { name: string; store: string }
      playlist: { name: string; version: string; slides: TvSlide[] } | null
      times: TvTime[]
      /** The TV works out store time from these, so a wrong clock or zone on the TV does not matter. */
      clock: { now: string; offsetMinutes: number }
      identifyUntil: string | null
    }

const SLIDES = {
  orderBy: { position: "asc" },
  select: { id: true, seconds: true, media: { select: { name: true, blobKey: true } } },
} as const

type SlideRow = { id: string; seconds: number; media: { name: string; blobKey: string } }

/** `fit`: ask for the 1920 x 1080 copy (the media route falls back to the full picture where there is none). */
function tvSlides(rows: SlideRow[], fit?: "fhd"): TvSlide[] {
  return rows.map((s) => ({ id: s.id, url: screenMediaUrl(s.media.blobKey, fit), seconds: s.seconds, name: s.media.name }))
}

/**
 * The code this TV shows. Reuses a live one, so a TV that reloads keeps
 * showing the same digits; makes a new one once the old has expired.
 */
export async function pairingFor(tokenHash: string, device: string | null): Promise<{ code: string; expiresAt: Date }> {
  const now = new Date()
  const live = await prisma.screenPairing.findUnique({ where: { tokenHash } })
  if (live && live.expiresAt > now) return { code: live.code, expiresAt: live.expiresAt }

  // A collision on the six digits is rare; try a few before giving up.
  for (let attempt = 0; attempt < 5; attempt++) {
    const code = newPairCode()
    const expiresAt = new Date(now.getTime() + PAIR_CODE_TTL_MS)
    try {
      await prisma.$transaction([
        // Only dead codes: a live one for this TV (made by a poll that ran at the
        // same moment) must survive, so the create below hits P2002 and shows it.
        prisma.screenPairing.deleteMany({ where: { expiresAt: { lte: now } } }),
        prisma.screenPairing.create({ data: { code, tokenHash, device, expiresAt } }),
      ])
      // Once per new code (every 10 minutes at most per TV), never per poll.
      await noteCodeShown(tokenHash, device)
      return { code, expiresAt }
    } catch (err) {
      if ((err as { code?: string }).code !== "P2002") throw err
      // Two polls from one TV at once: the other one made the code. Show that one, don't replace it.
      const other = await prisma.screenPairing.findUnique({ where: { tokenHash } })
      if (other && other.expiresAt > new Date()) return { code: other.code, expiresAt: other.expiresAt }
    }
  }
  throw new Error("Could not make a pairing code")
}

type Paired = Extract<TvContent, { paired: true }>
/** A paired answer as saved: the clock is added when it is served, and identifyUntil is checked then. */
type SavedPaired = Omit<Paired, "clock">

/**
 * What a TV should show now. From the saved answer while nothing has changed
 * (tv-cache.ts), so a check-in does not wake the database; from the database
 * otherwise, noting there that the TV was seen, at most once a minute.
 */
export async function contentFor(tokenHash: string, device: string | null, live = false): Promise<TvContent> {
  const saved = await savedContentFor(tokenHash, device, live)
  if (!saved.content) return freshContentFor(tokenHash, device, saved.gen)
  await saved.afterwards?.()
  return saved.content
}

/**
 * The answer from Redis, or null when it must come from the database. Costs one
 * Redis command. `gen` goes to `freshContentFor` on a miss.
 *
 * Every SEEN_NOTE_EVERY_MS it also asks Pusher whether the TV's socket is open.
 * If it is, the dashboard reads it as On from Pusher (`liveTvs`) and nothing is
 * written; only a TV without a socket notes "seen" in Redis. That runs after
 * the answer is sent (`after` in the route), so the TV never waits on Pusher.
 *
 * `live`: the TV says its socket is up (`?live=1`), so neither is needed: the
 * dashboard finds it On from Pusher. Before the TV said so, a live TV never
 * noted "seen", so every one of its check-ins was due and asked Pusher (490 of
 * 577 check-ins in 12 hours on 2026-11-29). Trusting it is safe: a TV that
 * claims a socket it does not have only shows itself as Off.
 */
export async function savedContentFor(
  tokenHash: string,
  device: string | null,
  live = false,
): Promise<{ content: TvContent | null; gen: number | null; afterwards?: () => Promise<void> }> {
  const { hit, gen, seenAt } = await readTv<TvContent | SavedPaired>(tokenHash, device)
  if (!hit) return { content: null, gen }
  // The answer may have been saved before a deploy: the player is always the one deployed now.
  if (!hit.paired) return { content: { ...hit, player: PLAYER_VERSION }, gen }
  const due = !live && (seenAt === null || Date.now() - seenAt >= SEEN_NOTE_EVERY_MS)
  const afterwards = due ? () => noteUnlessLive(tokenHash) : undefined
  return { content: serve(hit), gen, afterwards }
}

async function noteUnlessLive(tokenHash: string): Promise<void> {
  if ((await tvIsLive(tokenHash)) !== true) await noteSeen(tokenHash)
}

/** The answer from the database, saved to Redis under `gen` for the next check-in. */
export async function freshContentFor(tokenHash: string, device: string | null, gen: number | null): Promise<TvContent> {
  const content = await readContent(tokenHash, device)
  if (content.paired) {
    await noteSeen(tokenHash)
    const { clock: _clock, ...saved } = content
    await saveTv(tokenHash, gen, device, saved)
  } else {
    // Until the code runs out; claiming the TV forgets it sooner.
    await saveTv(tokenHash, gen, device, content, (Date.parse(content.expiresAt) - Date.now()) / 1000)
  }
  return content
}

function serve(saved: SavedPaired, now = new Date()): Paired {
  return {
    ...saved,
    player: PLAYER_VERSION,
    clock: { now: now.toISOString(), offsetMinutes: storeOffsetMinutes(now) },
    identifyUntil: saved.identifyUntil && Date.parse(saved.identifyUntil) > now.getTime() ? saved.identifyUntil : null,
  }
}

async function readContent(tokenHash: string, device: string | null): Promise<TvContent> {
  const screen = await prisma.screen.findUnique({
    where: { tokenHash },
    select: {
      id: true,
      accountId: true,
      storeId: true,
      name: true,
      lastSeenAt: true,
      device: true,
      store: { select: { name: true } },
      playlist: {
        select: {
          name: true,
          slides: SLIDES,
        },
      },
      identifyUntil: true,
      times: {
        orderBy: { createdAt: "asc" },
        select: { id: true, days: true, startMinute: true, endMinute: true, playlist: { select: { slides: SLIDES } } },
      },
    },
  })

  if (!screen) {
    const p = await pairingFor(tokenHash, device)
    return { paired: false, code: p.code, expiresAt: p.expiresAt.toISOString(), player: PLAYER_VERSION, qr: qrRows(pairLink(p.code)), push: tvPush(tokenHash) }
  }

  const now = new Date()
  if (!screen.lastSeenAt || now.getTime() - screen.lastSeenAt.getTime() >= SEEN_WRITE_EVERY_MS || (device && device !== screen.device)) {
    await prisma.$transaction([
      prisma.screen.update({
        where: { id: screen.id },
        data: { lastSeenAt: now, ...(device ? { device } : {}) },
        select: { id: true },
      }),
      // A code made for this TV while it was being paired is no use any more.
      prisma.screenPairing.deleteMany({ where: { tokenHash } }),
      // The TVs tab's update history: kept only when the app or player it reports moved.
      ...(updated(screen.device, device)
        ? [
            prisma.screenEvent.create({
              data: { kind: "updated", tv: tvTag(tokenHash), accountId: screen.accountId, screenName: screen.name, storeId: screen.storeId, device },
              select: { id: true },
            }),
          ]
        : []),
    ])
  }

  const pl = screen.playlist
  const fit = drawsFullHd(device ?? screen.device) ? "fhd" : undefined
  return {
    paired: true,
    player: PLAYER_VERSION,
    push: tvPush(tokenHash),
    screen: { name: screen.name, store: screen.store.name },
    playlist: pl
      ? {
          name: pl.name,
          version: playlistVersion(
            pl.slides.map((s) => ({ id: s.id, seconds: s.seconds, key: s.media.blobKey + (fit ?? "") })),
            pl.name,
          ),
          slides: tvSlides(pl.slides, fit),
        }
      : null,
    times: screen.times.map((t) => ({ id: t.id, days: t.days, start: t.startMinute, end: t.endMinute, slides: tvSlides(t.playlist.slides, fit) })),
    clock: { now: now.toISOString(), offsetMinutes: storeOffsetMinutes(now) },
    identifyUntil: screen.identifyUntil && screen.identifyUntil > now ? screen.identifyUntil.toISOString() : null,
  }
}

/** Whether the TV now reports a different app or player than the label saved for it. */
function updated(before: string | null, now: string | null): boolean {
  if (!now) return false
  const a = tvVersions(before)
  const b = tvVersions(now)
  if (!b.app && !b.player) return false
  return a.app !== b.app || a.player !== b.player
}
