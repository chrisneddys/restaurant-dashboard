"use server"

import { revalidatePath } from "next/cache"
import { z } from "zod"
import { prisma } from "@/lib/prisma"
import { deleteCheckPhoto } from "@/lib/blob"
import { logger } from "@/lib/logger"
import { hasOwnerAccess } from "@/lib/auth"
import { getSession } from "@/lib/auth-scope"
import { dayToDb, todayLA } from "@/lib/checks/time"
import { loadAccountCrew, resolvePerson } from "@/lib/counter/adapters/person-read"
import { isWriteUpPhotoKey } from "@/lib/counter/write-up-photo"
import { loadKnown, loadPersonRecord, readAttachments, type PersonRecord } from "@/lib/counter/adapters/write-up-read"
import { MAX_SIGNATURE_CHARS, REASON_IDS, SIGNATURE_PATH, STEP_IDS, type WriteUpAttachment } from "@/lib/counter/write-ups"

/**
 * The write path for employee write-ups. Owners only: every action starts
 * from `requireOwner`, and every row is found by id AND account, so a crafted
 * id from another account finds nothing. A signed write-up is locked: it can
 * be read or deleted, never changed.
 */

type Result<T = object> = ({ ok: true } & T) | { ok: false; error: string }

const GONE = "That write-up is not here any more."

async function requireOwner(): Promise<{ accountId: string; name: string }> {
  const session = await getSession()
  if (!session?.user) throw new Error("Unauthorized")
  if (!hasOwnerAccess(session.user.role)) throw new Error("Forbidden")
  return { accountId: session.user.accountId, name: session.user.name?.trim() || session.user.email || "An owner" }
}

function fail(err: unknown): { ok: false; error: string } {
  if (err instanceof z.ZodError) return { ok: false, error: err.issues[0]?.message ?? "Check the form" }
  if (err instanceof Error && ["Unauthorized", "Forbidden"].includes(err.message)) return { ok: false, error: err.message }
  console.error("[write-ups.action]", err)
  return { ok: false, error: "Couldn't save. Try again." }
}

function revalidateWriteUps() {
  revalidatePath("/dashboard/labor", "layout")
  revalidatePath("/m/labor", "layout")
}

const Input = z.object({
  id: z.string().max(40).nullable(),
  crewMemberId: z.string().min(1, "Pick who this is about").max(60),
  day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Pick the day it happened"),
  reason: z.enum(REASON_IDS, { error: "Pick what it is for" }),
  details: z.string().trim().min(1, "Write what happened").max(4000, "That is too long. Keep it under 4,000 characters."),
  step: z.enum(STEP_IDS, { error: "Pick a step" }),
  photoKey: z.string().max(200).nullable(),
  attachmentIds: z.array(z.string().max(500)).max(20),
})

export async function saveWriteUp(raw: z.input<typeof Input>): Promise<Result<{ id: string }>> {
  try {
    const owner = await requireOwner()
    const input = Input.parse(raw)
    const today = todayLA(new Date())
    if (input.day > today) return { ok: false, error: "That day hasn't happened yet." }
    if (Number.isNaN(dayToDb(input.day).getTime())) return { ok: false, error: "Pick the day it happened" }
    if (input.photoKey !== null && !isWriteUpPhotoKey(owner.accountId, input.photoKey)) {
      return { ok: false, error: "That photo didn't save. Add it again." }
    }
    const [crew, existing] = await Promise.all([
      loadAccountCrew(owner.accountId),
      input.id === null
        ? null
        : prisma.writeUp.findFirst({ where: { id: input.id, accountId: owner.accountId }, select: { signedAt: true, attachments: true, photoKey: true } }),
    ])
    const who = crew.find((c) => c.id === input.crewMemberId)
    if (!who) return { ok: false, error: "Pick who this is about" }
    if (input.id !== null && !existing) return { ok: false, error: GONE }
    if (existing?.signedAt) return { ok: false, error: "It is signed, so it can't be changed." }

    // The browser names records by id only; the words and the link are the
    // app's own, read again here, so nothing typed can pose as a record.
    let attachments: WriteUpAttachment[] = []
    if (input.attachmentIds.length > 0) {
      const person = await resolvePerson(owner.accountId, who.id)
      const known = person ? await loadKnown(owner.accountId, person, today) : []
      const saved = readAttachments(existing?.attachments)
      attachments = input.attachmentIds
        .map((id) => known.find((k) => k.id === id) ?? saved.find((k) => k.id === id))
        .filter((a): a is WriteUpAttachment => Boolean(a))
    }

    const data = {
      storeId: who.storeId,
      crewMemberId: who.id,
      harriUserId: who.harriUserId,
      personName: who.name,
      happenedOn: dayToDb(input.day),
      reason: input.reason,
      details: input.details,
      step: input.step,
      photoKey: input.photoKey,
      attachments,
    }
    let id = input.id
    if (id === null) {
      id = (await prisma.writeUp.create({ data: { ...data, accountId: owner.accountId, reportedBy: owner.name }, select: { id: true } })).id
    } else {
      // Signed on a phone while this was open: the lock wins.
      const { count } = await prisma.writeUp.updateMany({ where: { id, accountId: owner.accountId, signedAt: null, photoKey: existing!.photoKey }, data })
      if (count === 0) return { ok: false, error: "It was just signed or changed somewhere else. Close this and open it again." }
      if (existing!.photoKey !== input.photoKey) await dropPhoto(owner.accountId, existing!.photoKey)
    }
    revalidateWriteUps()
    return { ok: true, id }
  } catch (err) {
    return fail(err)
  }
}

const SignInput = z.object({
  id: z.string().min(1).max(40),
  /** `updatedAt` of the wording on screen: a signature only counts for what was read. */
  version: z.iso.datetime(),
  path: z.string().max(MAX_SIGNATURE_CHARS, "That signature is too long. Clear it and sign again.").regex(SIGNATURE_PATH, "Sign in the box first."),
})

export async function signWriteUp(raw: z.input<typeof SignInput>): Promise<Result> {
  try {
    const owner = await requireOwner()
    const input = SignInput.parse(raw)
    const { count } = await prisma.writeUp.updateMany({
      where: { id: input.id, accountId: owner.accountId, signedAt: null, updatedAt: new Date(input.version) },
      data: { signature: input.path, signedAt: new Date() },
    })
    if (count === 0) return { ok: false, error: "It was changed or signed while this was open. Close this, read it again, then sign." }
    revalidateWriteUps()
    return { ok: true }
  } catch (err) {
    return fail(err)
  }
}

/** Its picture goes with it. The record is already gone, so a storage hiccup is logged, not shown. */
async function dropPhoto(accountId: string, key: string | null) {
  if (key === null || !isWriteUpPhotoKey(accountId, key)) return
  // A save sent twice leaves two write-ups with one picture: it stays for the other.
  if ((await prisma.writeUp.count({ where: { accountId, photoKey: key } })) > 0) return
  await deleteCheckPhoto(key).catch((err) => logger.error("[write-ups.photo] could not delete a photo", err))
}

export async function deleteWriteUp(id: string): Promise<Result> {
  try {
    const owner = await requireOwner()
    const where = { id: z.string().min(1).max(40).parse(id), accountId: owner.accountId }
    const row = await prisma.writeUp.findFirst({ where, select: { photoKey: true } })
    const { count } = await prisma.writeUp.deleteMany({ where })
    if (count === 0) return { ok: false, error: GONE }
    await dropPhoto(owner.accountId, row?.photoKey ?? null)
    revalidateWriteUps()
    return { ok: true }
  } catch (err) {
    return fail(err)
  }
}

/** What the app knows about the person just picked on the form. A read, so nothing is revalidated. */
export async function readPersonRecord(crewMemberId: string): Promise<Result<{ record: PersonRecord }>> {
  try {
    const owner = await requireOwner()
    const record = await loadPersonRecord(owner.accountId, z.string().min(1).max(60).parse(crewMemberId), todayLA(new Date()))
    return record ? { ok: true, record } : { ok: false, error: "That person is not on a crew list any more." }
  } catch (err) {
    return fail(err)
  }
}
