"use server"

import { randomUUID } from "node:crypto"
import { cookies } from "next/headers"
import { revalidatePath } from "next/cache"
import { z } from "zod"
import type { PoolClient } from "pg"
import { accountId, pool } from "@/lib/db"
import { COOKIE, tokenOk } from "@/lib/pin"
import { JOBS, LEADER_CRITERIA, MAX_NOTE_CHARS, cleanScores, isLeaderRole, nameKey, roleOf } from "@/lib/leaders"

/**
 * Place someone in a seat, note a seat, score or note a person, add someone
 * who is not in the crew list. Every action checks the PIN cookie and works
 * only on this app's account: a store id or person key from the page is only
 * used paired with that account.
 */

export type LeaderResult = { ok: true } | { ok: false; error: string }

class Refused extends Error {}

const BY = "Leaders app"

async function who(): Promise<string> {
  const jar = await cookies()
  if (!tokenOk(jar.get(COOKIE)?.value)) throw new Refused("Enter the PIN again")
  return accountId()
}

async function ownStore(acc: string, storeId: string) {
  const r = await pool.query(`SELECT 1 FROM "Store" WHERE "id" = $1 AND "accountId" = $2`, [storeId, acc])
  if (r.rowCount === 0) throw new Refused("That store isn't on this board")
}

function seatOk(role: string, slot: number) {
  const r = isLeaderRole(role) ? roleOf(role) : null
  if (!r || slot < 0 || slot >= r.slots) throw new Refused("That seat doesn't exist")
}

async function isCrew(acc: string, key: string): Promise<boolean> {
  const r = await pool.query<{ firstName: string; lastName: string | null }>(
    `SELECT c."firstName", c."lastName" FROM "CrewMember" c JOIN "Store" s ON s."id" = c."storeId" WHERE c."active" AND s."accountId" = $1`,
    [acc],
  )
  return r.rows.some((c) => nameKey(`${c.firstName} ${c.lastName ?? ""}`) === key)
}

/** Someone the board can place: in this account's crew list or saved here. */
async function knownPerson(acc: string, key: string): Promise<boolean> {
  const r = await pool.query(`SELECT 1 FROM "LeaderPerson" WHERE "accountId" = $1 AND "nameKey" = $2`, [acc, key])
  if (r.rowCount) return true
  return isCrew(acc, key)
}

function done(): LeaderResult {
  revalidatePath("/")
  return { ok: true }
}

async function guard(fn: () => Promise<LeaderResult>): Promise<LeaderResult> {
  try {
    return await fn()
  } catch (err) {
    if (err instanceof Refused) return { ok: false, error: err.message }
    if (err instanceof z.ZodError) return { ok: false, error: "That didn't look right. Try again" }
    console.error("[leaders]", err)
    return { ok: false, error: "That didn't save. Try again" }
  }
}

async function tx<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect()
  try {
    await c.query("BEGIN")
    const out = await fn(c)
    await c.query("COMMIT")
    return out
  } catch (err) {
    await c.query("ROLLBACK").catch(() => {})
    throw err
  } finally {
    c.release()
  }
}

type SeatId = { storeId: string; role: string; slot: number }
const Seat = z.object({ storeId: z.string().min(1), role: z.string(), slot: z.number().int() })

async function putSeat(c: PoolClient, s: SeatId, personKey: string | null) {
  await c.query(
    `INSERT INTO "LeaderSeat" ("id","storeId","role","slot","personKey","updatedBy","updatedAt") VALUES ($1,$2,$3,$4,$5,$6,now())
     ON CONFLICT ("storeId","role","slot") DO UPDATE SET "personKey" = EXCLUDED."personKey", "updatedBy" = EXCLUDED."updatedBy", "updatedAt" = now()`,
    [`lds_${randomUUID()}`, s.storeId, s.role, s.slot, personKey, BY],
  )
}

/**
 * Put `personKey` in a seat, or empty it with null. With `from`, the person
 * came from another seat: whoever sat in the target moves back there (a swap),
 * or `from` is emptied. A seat's note stays with the seat.
 */
export async function placeLeader(input: { storeId: string; role: string; slot: number; personKey: string | null; from?: SeatId | null }): Promise<LeaderResult> {
  return guard(async () => {
    const acc = await who()
    const to = Seat.parse(input)
    const key = input.personKey == null ? null : z.string().min(1).max(200).parse(input.personKey)
    const from = input.from ? Seat.parse(input.from) : null
    seatOk(to.role, to.slot)
    await ownStore(acc, to.storeId)
    if (from) {
      seatOk(from.role, from.slot)
      if (from.storeId !== to.storeId) await ownStore(acc, from.storeId)
    }
    if (key && !(await knownPerson(acc, key))) throw new Refused("That person isn't on the list any more")
    await tx(async (c) => {
      const get = async (s: SeatId) =>
        (await c.query<{ personKey: string | null }>(`SELECT "personKey" FROM "LeaderSeat" WHERE "storeId" = $1 AND "role" = $2 AND "slot" = $3 FOR UPDATE`, [s.storeId, s.role, s.slot])).rows[0]
      const was = await get(to)
      if (from && key) {
        // Someone else may have changed the board since this one loaded.
        const old = await get(from)
        if (old?.personKey !== key) throw new Refused("The board changed. Reload and try again")
      }
      await putSeat(c, to, key)
      const same = from && from.storeId === to.storeId && from.role === to.role && from.slot === to.slot
      if (from && !same) {
        const back = was?.personKey && was.personKey !== key ? was.personKey : null
        await putSeat(c, from, back)
      }
    })
    return done()
  })
}

const Note = z.string().max(MAX_NOTE_CHARS, `Keep notes under ${MAX_NOTE_CHARS} letters`)

export async function setSeatNote(input: SeatId & { note: string }): Promise<LeaderResult> {
  return guard(async () => {
    const acc = await who()
    const s = Seat.parse(input)
    const note = Note.parse(input.note).trim()
    seatOk(s.role, s.slot)
    await ownStore(acc, s.storeId)
    await pool.query(
      `INSERT INTO "LeaderSeat" ("id","storeId","role","slot","note","updatedBy","updatedAt") VALUES ($1,$2,$3,$4,$5,$6,now())
       ON CONFLICT ("storeId","role","slot") DO UPDATE SET "note" = EXCLUDED."note", "updatedBy" = EXCLUDED."updatedBy", "updatedAt" = now()`,
      [`lds_${randomUUID()}`, s.storeId, s.role, s.slot, note || null, BY],
    )
    return done()
  })
}

const ScoreInput = z.record(z.string(), z.number().int().min(1).max(5))

/** Save a person's scores, note and owner flag. Creates their saved row the first time. */
export async function savePerson(input: { key: string; name: string; scores: Record<string, number>; note: string; isOwner: boolean }): Promise<LeaderResult> {
  return guard(async () => {
    const acc = await who()
    const key = nameKey(z.string().min(1).max(200).parse(input.key))
    const name = z.string().min(1).max(200).parse(input.name).trim()
    const raw = ScoreInput.parse(input.scores)
    if (Object.keys(raw).some((k) => !LEADER_CRITERIA.some((c) => c.key === k))) throw new Refused("Unknown score")
    const scores = cleanScores(raw)
    const note = Note.parse(input.note).trim()
    const isOwner = z.boolean().parse(input.isOwner)
    if (!(await knownPerson(acc, key))) throw new Refused("That person isn't on the list any more")
    await pool.query(
      `INSERT INTO "LeaderPerson" ("id","accountId","nameKey","name","scores","isOwner","note","storeIds","updatedBy","updatedAt")
       VALUES ($1,$2,$3,$4,$5,$6,$7,ARRAY[]::text[],$8,now())
       ON CONFLICT ("accountId","nameKey") DO UPDATE SET "scores" = EXCLUDED."scores", "isOwner" = EXCLUDED."isOwner", "note" = EXCLUDED."note", "updatedBy" = EXCLUDED."updatedBy", "updatedAt" = now()`,
      [`ldp_${randomUUID()}`, acc, key, name, JSON.stringify(scores), isOwner, note || null, BY],
    )
    return done()
  })
}

const AddInput = z.object({
  name: z.string().trim().min(3).max(120),
  storeIds: z.array(z.string().min(1)).min(1, "Pick at least one store").max(20),
  job: z.enum(JOBS).nullable(),
  isOwner: z.boolean(),
})

/** Someone who isn't in Harri or the crew list yet. If Harri adds them later, the two meet on their name. */
export async function addLeaderPerson(input: { name: string; storeIds: string[]; job: string | null; isOwner: boolean }): Promise<LeaderResult> {
  return guard(async () => {
    const acc = await who()
    const parsed = AddInput.safeParse(input)
    if (!parsed.success) throw new Refused(parsed.error.issues[0]?.message ?? "Check the name and stores")
    const v = parsed.data
    const name = v.name.replace(/\s+/g, " ")
    if (name.split(" ").length < 2) throw new Refused("Type a first and last name")
    const key = nameKey(name)
    const storeIds = [...new Set(v.storeIds)]
    const owned = await pool.query(`SELECT 1 FROM "Store" WHERE "id" = ANY($1) AND "accountId" = $2`, [storeIds, acc])
    if (owned.rowCount !== storeIds.length) throw new Refused("That store isn't on this board")
    if (await knownPerson(acc, key)) throw new Refused(`${name} is already on the list`)
    await pool.query(
      `INSERT INTO "LeaderPerson" ("id","accountId","nameKey","name","addedByHand","isOwner","storeIds","job","updatedBy","updatedAt")
       VALUES ($1,$2,$3,$4,true,$5,$6,$7,$8,now())`,
      [`ldp_${randomUUID()}`, acc, key, name, v.isOwner, storeIds, v.job, BY],
    )
    return done()
  })
}

/** Take someone added by hand off the board, and out of any seat they hold. */
export async function removeLeaderPerson(input: { key: string }): Promise<LeaderResult> {
  return guard(async () => {
    const acc = await who()
    const key = nameKey(z.string().min(1).max(200).parse(input.key))
    const row = (await pool.query<{ id: string; addedByHand: boolean }>(`SELECT "id","addedByHand" FROM "LeaderPerson" WHERE "accountId" = $1 AND "nameKey" = $2`, [acc, key])).rows[0]
    if (!row?.addedByHand || (await isCrew(acc, key))) throw new Refused("Only someone added here can be removed here")
    await tx(async (c) => {
      await c.query(`UPDATE "LeaderSeat" l SET "personKey" = NULL, "updatedAt" = now() FROM "Store" s WHERE s."id" = l."storeId" AND s."accountId" = $1 AND l."personKey" = $2`, [acc, key])
      await c.query(`DELETE FROM "LeaderPerson" WHERE "id" = $1`, [row.id])
    })
    return done()
  })
}
