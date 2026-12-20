"use server"

import { revalidatePath } from "next/cache"
import { z } from "zod"
import { prisma } from "@/lib/prisma"
import { hasOwnerAccess } from "@/lib/auth"
import { getSession } from "@/lib/auth-scope"
import { JOBS, LEADER_CRITERIA, MAX_NOTE_CHARS, cleanScores, isLeaderRole, nameKey, roleOf } from "@/lib/counter/leaders"

/**
 * Stores › Leaders: place someone in a seat, note a seat, score or note a
 * person, add someone who is not in the crew list. Every action reads the
 * session first and filters by its `accountId`; a store id or a person key
 * from the client is only used paired with that account.
 */

export type LeaderResult = { ok: true } | { ok: false; error: string }

class Refused extends Error {}

async function who(): Promise<{ accountId: string; by: string }> {
  const session = await getSession()
  if (!session?.user) throw new Refused("You're signed out. Sign in again")
  if (!hasOwnerAccess(session.user.role)) throw new Refused("Only an owner can change the leaders board")
  return { accountId: session.user.accountId, by: session.user.name || session.user.email || session.user.id }
}

async function ownStore(accountId: string, storeId: string) {
  const store = await prisma.store.findFirst({ where: { id: storeId, accountId }, select: { id: true } })
  if (!store) throw new Refused("That store isn't on this account")
}

function seatOk(role: string, slot: number) {
  const r = isLeaderRole(role) ? roleOf(role) : null
  if (!r || slot < 0 || slot >= r.slots) throw new Refused("That seat doesn't exist")
}

/** Someone the board can place: in this account's crew list or saved here. */
async function knownPerson(accountId: string, key: string): Promise<boolean> {
  const saved = await prisma.leaderPerson.findUnique({ where: { accountId_nameKey: { accountId, nameKey: key } }, select: { id: true } })
  if (saved) return true
  return isCrew(accountId, key)
}

async function isCrew(accountId: string, key: string): Promise<boolean> {
  const crew = await prisma.crewMember.findMany({
    where: { active: true, store: { accountId } },
    select: { firstName: true, lastName: true },
  })
  return crew.some((c) => nameKey(`${c.firstName} ${c.lastName ?? ""}`) === key)
}

function done(): LeaderResult {
  revalidatePath("/dashboard/leaders")
  revalidatePath("/m/leaders")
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

const Seat = z.object({ storeId: z.string().min(1), role: z.string(), slot: z.number().int() })

/**
 * Put `personKey` in a seat, or empty it with null. With `from`, the person
 * came from another seat: whoever sat in the target moves back there (a swap),
 * or `from` is emptied. A seat's note stays with the seat.
 */
export async function placeLeader(input: {
  storeId: string
  role: string
  slot: number
  personKey: string | null
  from?: { storeId: string; role: string; slot: number } | null
}): Promise<LeaderResult> {
  return guard(async () => {
    const { accountId, by } = await who()
    const to = Seat.parse(input)
    const key = input.personKey == null ? null : z.string().min(1).max(200).parse(input.personKey)
    const from = input.from ? Seat.parse(input.from) : null
    seatOk(to.role, to.slot)
    await ownStore(accountId, to.storeId)
    if (from) {
      seatOk(from.role, from.slot)
      if (from.storeId !== to.storeId) await ownStore(accountId, from.storeId)
    }
    if (key && !(await knownPerson(accountId, key))) throw new Refused("That person isn't on the list any more")
    const at = (s: { storeId: string; role: string; slot: number }) => ({ storeId_role_slot: { storeId: s.storeId, role: s.role, slot: s.slot } })
    await prisma.$transaction(async (tx) => {
      const was = await tx.leaderSeat.findUnique({ where: at(to), select: { personKey: true } })
      if (from && key) {
        // Someone else may have changed the board since this one loaded.
        const old = await tx.leaderSeat.findUnique({ where: at(from), select: { personKey: true } })
        if (old?.personKey !== key) throw new Refused("The board changed. Reload and try again")
      }
      await tx.leaderSeat.upsert({ where: at(to), create: { ...to, personKey: key, updatedBy: by }, update: { personKey: key, updatedBy: by } })
      const same = from && from.storeId === to.storeId && from.role === to.role && from.slot === to.slot
      if (from && !same) {
        const back = was?.personKey && was.personKey !== key ? was.personKey : null
        await tx.leaderSeat.upsert({ where: at(from), create: { ...from, personKey: back, updatedBy: by }, update: { personKey: back, updatedBy: by } })
      }
    })
    return done()
  })
}

export async function setSeatNote(input: { storeId: string; role: string; slot: number; note: string }): Promise<LeaderResult> {
  return guard(async () => {
    const { accountId, by } = await who()
    const s = Seat.parse(input)
    const note = z.string().max(MAX_NOTE_CHARS, `Keep notes under ${MAX_NOTE_CHARS} letters`).parse(input.note).trim()
    seatOk(s.role, s.slot)
    await ownStore(accountId, s.storeId)
    await prisma.leaderSeat.upsert({
      where: { storeId_role_slot: { storeId: s.storeId, role: s.role, slot: s.slot } },
      create: { ...s, note: note || null, updatedBy: by },
      update: { note: note || null, updatedBy: by },
    })
    return done()
  })
}

const ScoreInput = z.record(z.string(), z.number().int().min(1).max(5))

/** Save a person's scores, note and owner flag. Creates their saved row the first time. */
export async function savePerson(input: { key: string; name: string; scores: Record<string, number>; note: string; isOwner: boolean }): Promise<LeaderResult> {
  return guard(async () => {
    const { accountId, by } = await who()
    const key = nameKey(z.string().min(1).max(200).parse(input.key))
    const name = z.string().min(1).max(200).parse(input.name).trim()
    const raw = ScoreInput.parse(input.scores)
    if (Object.keys(raw).some((k) => !LEADER_CRITERIA.some((c) => c.key === k))) throw new Refused("Unknown score")
    const scores = cleanScores(raw)
    const note = z.string().max(MAX_NOTE_CHARS, `Keep notes under ${MAX_NOTE_CHARS} letters`).parse(input.note).trim()
    const isOwner = z.boolean().parse(input.isOwner)
    if (!(await knownPerson(accountId, key))) throw new Refused("That person isn't on the list any more")
    await prisma.leaderPerson.upsert({
      where: { accountId_nameKey: { accountId, nameKey: key } },
      create: { accountId, nameKey: key, name, scores, isOwner, note: note || null, updatedBy: by },
      update: { scores, isOwner, note: note || null, updatedBy: by },
    })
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
    const { accountId, by } = await who()
    const parsed = AddInput.safeParse(input)
    if (!parsed.success) throw new Refused(parsed.error.issues[0]?.message ?? "Check the name and stores")
    const v = parsed.data
    const name = v.name.replace(/\s+/g, " ")
    if (name.split(" ").length < 2) throw new Refused("Type a first and last name")
    const key = nameKey(name)
    const storeIds = [...new Set(v.storeIds)]
    const owned = await prisma.store.count({ where: { id: { in: storeIds }, accountId } })
    if (owned !== storeIds.length) throw new Refused("That store isn't on this account")
    if (await knownPerson(accountId, key)) throw new Refused(`${name} is already on the list`)
    await prisma.leaderPerson.create({
      data: { accountId, nameKey: key, name, addedByHand: true, isOwner: v.isOwner, storeIds, job: v.job, updatedBy: by },
    })
    return done()
  })
}

/** Take someone added by hand off the board, and out of any seat they hold. */
export async function removeLeaderPerson(input: { key: string }): Promise<LeaderResult> {
  return guard(async () => {
    const { accountId } = await who()
    const key = nameKey(z.string().min(1).max(200).parse(input.key))
    const row = await prisma.leaderPerson.findUnique({ where: { accountId_nameKey: { accountId, nameKey: key } }, select: { id: true, addedByHand: true } })
    if (!row?.addedByHand || (await isCrew(accountId, key))) throw new Refused("Only someone added here can be removed here")
    await prisma.$transaction([
      prisma.leaderSeat.updateMany({ where: { personKey: key, store: { accountId } }, data: { personKey: null } }),
      prisma.leaderPerson.delete({ where: { id: row.id } }),
    ])
    return done()
  })
}

