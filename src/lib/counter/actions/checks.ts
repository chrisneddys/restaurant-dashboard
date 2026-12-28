"use server"

import { createHash } from "node:crypto"
import { revalidatePath } from "next/cache"
import { after } from "next/server"
import { checkThumbKey, deleteCheckObjects } from "@/lib/blob"
import { z } from "zod"
import { logger } from "@/lib/logger"
import { prisma } from "@/lib/prisma"
import { hasOwnerAccess } from "@/lib/auth"
import { requireOwnerStore, getSession } from "@/lib/auth-scope"
import { getAccountStores } from "@/lib/account-stores"
import { checkLink } from "@/lib/checks/crew"
import { sendPinEmail } from "@/lib/checks/email"
import { normalizeUsPhone } from "@/lib/checks/text"
import {
  isUniqueViolation,
  newCheckCode,
  isWeakPin,
  OWNER_OFF,
  pickPin,
  syncCrewFromHarri,
} from "@/lib/checks/setup"
import { addDays, dayToDb, todayLA, WINDOW_SELECT } from "@/lib/checks/time"
import { CLOSED_DAY_NOTE } from "@/lib/checks/missed-alerts"
import { setChecksQuietUntil } from "@/lib/checks/quiet"
import { reopenAfterHoursChange } from "@/lib/checks/close"
import { loadCheckGrid, type SubmissionContent } from "@/lib/checks/data"
import { MAX_PHOTO_KEEP_DAYS, MIN_PHOTO_KEEP_DAYS } from "@/lib/checks/photo-keep"
import { bumpChecksGen } from "@/lib/checks/state-gate"
import { isMessageId, MAX_EXTRA_TASK_CHARS, newMessageId } from "@/lib/checks/message-types"
import { isDue, nextDue } from "@/lib/checks/repeats"
import { translateCheckMessage } from "@/lib/checks/translate-message"
import { nextCheckDay, saveCheckMessage } from "@/lib/checks/messages"
import { isHelpPhotoKey, MAX_HELP_CHARS, MAX_HELP_PHOTOS } from "@/lib/checks/help"
import { planChecklistWrites, TEMPLATE_HOURS_SELECT } from "@/lib/checks/checklist-diff"

/**
 * The owner's write path for store checks. Every action starts from
 * `requireOwnerStore`, which checks the session, owner access and that the
 * store is in the caller's account, so a crafted id from another tenant is
 * refused before anything is read.
 */

export type ActionResult = { ok: true; message?: string } | { ok: false; error: string }

const KIND = z.enum(["MORNING", "EVENING"])
const text = (max: number, what: string) => z.string().trim().max(max, `${what} is too long. Keep it under ${max} characters.`)
/** A task line, in either language. Spanish runs longer than English, so this is roomy. */
const MAX_TASK_CHARS = 240
/** A row that already exists keeps its id, so ticks on today's form stay on their task. */
const rowId = z.string().max(40).optional()

const MAX_MIN = 1440 + 6 * 60

const ChecklistInput = z.object({
  storeId: z.string().min(1),
  kind: KIND,
  // Past 1439 is after midnight and still counts for the night before.
  opensAtMin: z.number().int().min(0).max(MAX_MIN - 1, "A check that opens after midnight has to open before 6:00 am"),
  submitFromMin: z.number().int().min(0).max(MAX_MIN - 1),
  dueAtMin: z.number().int().min(1).max(MAX_MIN),
  /** Empty, or seven submit-until times (Sunday first) for stores whose close moves by night. */
  dueByWeekday: z.array(z.number().int().min(1).max(MAX_MIN)).refine((a) => a.length === 0 || a.length === 7, "Set a time for every day").optional(),
  graceMin: z.number().int().min(0).max(240).default(0),
  enabled: z.boolean(),
  /** Thanksgiving: off that day, or its own hours (`thanksgivingDueMin` set), or the usual hours. Left out keeps what is saved. */
  thanksgivingOff: z.boolean().optional(),
  thanksgivingOpensMin: z.number().int().min(0).max(1439).nullable().optional(),
  thanksgivingDueMin: z.number().int().min(1).max(MAX_MIN).nullable().optional(),
  /** Christmas Day: the same three choices. */
  christmasOff: z.boolean().optional(),
  christmasOpensMin: z.number().int().min(0).max(1439).nullable().optional(),
  christmasDueMin: z.number().int().min(1).max(MAX_MIN).nullable().optional(),
  /** Saved row ids this editor has been shown. Given: a row is deleted only if it is one of these (see planChecklistWrites). */
  knownIds: z.array(z.string().max(40)).max(4000).optional(),
  sections: z
    .array(
      z.object({
        id: rowId,
        nameEn: text(60, "A section name").min(1, "Every section needs a name"),
        nameEs: text(60, "A section name in Spanish"),
        // Off hides the section from crew; its tasks stay saved.
        enabled: z.boolean().default(true),
        items: z
          .array(
            z.object({
              id: rowId,
              en: text(MAX_TASK_CHARS, "A task").min(1, "A task is empty"),
              es: text(MAX_TASK_CHARS, "A task in Spanish"),
              photoRequired: z.boolean(),
              helpEn: z.string().max(MAX_HELP_CHARS, "How-to steps are too long. Keep them short.").default(""),
              helpEs: z.string().max(MAX_HELP_CHARS, "How-to steps are too long. Keep them short.").default(""),
              helpPhotos: z.array(z.string().max(200)).max(MAX_HELP_PHOTOS, `A how-to holds up to ${MAX_HELP_PHOTOS} photos`).default([]),
              helpTicks: z.boolean().default(false),
            }),
          )
          .max(40, "A section holds up to 40 tasks"),
      }),
    )
    .min(1, "A check needs at least one section")
    .max(8, "A check holds up to 8 sections")
    .refine((ss) => ss.some((s) => s.items.length > 0), "A check needs at least one task")
})
  // A check that is off may have every section off too; one that is on needs something to show.
  .refine(
    (c) => !c.enabled || c.sections.some((s) => s.enabled && s.items.length > 0),
    "Every section is off, so crew would see nothing. Switch one on, or turn the whole check off.",
  )

/**
 * The pages show the change, the checks cron reads the database on its next
 * run (checks/quiet.ts), and every open crew phone on its next refresh
 * (checks/state-gate.ts).
 */
async function revalidateChecks() {
  revalidatePath("/dashboard/checks", "layout")
  revalidatePath("/m/checks", "layout")
  await Promise.all([setChecksQuietUntil(null), bumpChecksGen()])
}

function fail(err: unknown): ActionResult {
  if (err instanceof z.ZodError) return { ok: false, error: err.issues[0]?.message ?? "Check the form" }
  if (err instanceof Error && ["Unauthorized", "Forbidden", "Store not found"].includes(err.message)) {
    return { ok: false, error: err.message }
  }
  console.error("[checks.action]", err)
  return { ok: false, error: "Couldn't save. Try again." }
}

/** What is wrong with one holiday's own hours, in the owner's words, or null. */
function holidayProblem(name: string, opensMin: number | null | undefined, dueMin: number | null | undefined, usualOpens: number): string | null {
  if ((opensMin === undefined) !== (dueMin === undefined)) return `Send both ${name} times, or neither`
  if (dueMin == null) return null
  const opens = opensMin ?? usualOpens
  if (opens >= 1440) return `${name} hours have to open before midnight`
  if (dueMin <= opens) return `${name} hours have to close after they open`
  if (dueMin - opens >= 1440) return `${name} hours have to be shorter than a day`
  return null
}

/** The saved rows' ids, in the order sent, so the editor can swap its temporary ids for real ones. */
type SavedChecklistIds = Array<{ id: string; items: string[] }>

export async function saveChecklist(
  raw: z.input<typeof ChecklistInput>,
): Promise<ActionResult | { ok: true; message: string; saved: SavedChecklistIds }> {
  try {
    const input = ChecklistInput.parse(raw)
    // Seven equal days are the same as none, and keep the summary short.
    const byDay = input.dueByWeekday ?? []
    const dueByWeekday = byDay.every((d) => d === input.dueAtMin) ? [] : byDay
    if (input.submitFromMin < input.opensAtMin) {
      return { ok: false, error: "Submit can't open before crew can see the list" }
    }
    for (const due of [input.dueAtMin, ...dueByWeekday]) {
      if (due <= input.submitFromMin) return { ok: false, error: "Submit has to close after it opens" }
      // One day's window must end before the next day's opens.
      if (due + input.graceMin - input.opensAtMin >= 1440) {
        return { ok: false, error: "The whole check, from when crew can see it to when Submit closes, has to be shorter than a day" }
      }
    }
    const holidayError =
      holidayProblem("Thanksgiving", input.thanksgivingOpensMin, input.thanksgivingDueMin, input.opensAtMin) ??
      holidayProblem("Christmas", input.christmasOpensMin, input.christmasDueMin, input.opensAtMin)
    if (holidayError) return { ok: false, error: holidayError }
    await requireOwnerStore(input.storeId)
    // A how-to photo must be one this account uploaded, never a key typed in.
    const helpKeys = input.sections.flatMap((s) => s.items.flatMap((i) => i.helpPhotos))
    if (helpKeys.length > 0) {
      const accountId = (await getSession())?.user?.accountId
      if (!accountId) return { ok: false, error: "Unauthorized" }
      if (helpKeys.some((k) => !isHelpPhotoKey(accountId, k))) {
        return { ok: false, error: "A how-to photo didn't upload properly. Remove it and add it again." }
      }
    }
    // One read of the check as saved, every field the save could change, so
    // only rows that differ are written: the editor saves by itself a moment
    // after each edit, and a 45-task list used to cost ~50 writes every time.
    const tpl = await prisma.checkTemplate.findUnique({
      where: { storeId_kind: { storeId: input.storeId, kind: input.kind } },
      select: {
        id: true,
        ...TEMPLATE_HOURS_SELECT,
        sections: {
          select: {
            id: true,
            position: true,
            nameEn: true,
            nameEs: true,
            photoRequired: true,
            enabled: true,
            items: {
              select: {
                id: true,
                sectionId: true,
                position: true,
                textEn: true,
                textEs: true,
                photoRequired: true,
                helpEn: true,
                helpEs: true,
                helpPhotos: true,
                helpTicks: true,
              },
            },
          },
        },
      },
    })
    if (!tpl) return { ok: false, error: "That check doesn't exist yet. Reload the page." }

    const plan = planChecklistWrites(tpl, {
      opensAtMin: input.opensAtMin,
      submitFromMin: input.submitFromMin,
      dueAtMin: input.dueAtMin,
      dueByWeekday,
      graceMin: input.graceMin,
      enabled: input.enabled,
      thanksgivingOff: input.thanksgivingOff,
      thanksgivingOpensMin: input.thanksgivingDueMin === null ? null : input.thanksgivingOpensMin,
      thanksgivingDueMin: input.thanksgivingDueMin,
      christmasOff: input.christmasOff,
      christmasOpensMin: input.christmasDueMin === null ? null : input.christmasOpensMin,
      christmasDueMin: input.christmasDueMin,
    }, input.sections, input.knownIds ? new Set(input.knownIds) : undefined)

    const saved: SavedChecklistIds = []
    const writes = plan.hours ? 1 : 0
    if (writes + plan.writeCount === 0) {
      // Nothing differs from what is saved: no transaction, no reopen check,
      // and no revalidate (which would wake every crew phone for nothing).
      for (const s of plan.sections) saved.push({ id: s.id!, items: s.items.map((i) => i.id!) })
      return { ok: true, message: "Saved. Crew see the new list straight away.", saved }
    }
    // Tasks an Undo is putting back keep the id they had (their ticks today
    // hang on it), unless a row holds that id again.
    const back = plan.sections.flatMap((s) => s.items.flatMap((i) => (i.was ? [i.was] : [])))
    const taken = new Set(back.length === 0 ? [] : (await prisma.checkItem.findMany({ where: { id: { in: back } }, select: { id: true } })).map((r) => r.id))
    await prisma.$transaction(async (tx) => {
      saved.length = 0
      if (plan.hours) {
        // Switched on now: the days it was off are not missed days.
        const switchedOn = input.enabled && !tpl.enabled
        await tx.checkTemplate.update({ where: { id: tpl.id }, data: { ...plan.hours, ...(switchedOn ? { activeSince: new Date() } : {}) } })
      }
      if (plan.removedItems > 0) {
        await tx.checkItem.deleteMany({ where: { section: { templateId: tpl.id }, id: { in: plan.removeItems } } })
      }
      for (const s of plan.sections) {
        const sectionId = s.id
          ? (s.data ? (await tx.checkSection.update({ where: { id: s.id }, data: s.data, select: { id: true } })).id : s.id)
          : (await tx.checkSection.create({ data: { ...s.data!, templateId: tpl.id }, select: { id: true } })).id
        const items: string[] = []
        for (const i of s.items) {
          const itemId = i.id
            ? (i.data
                ? (await tx.checkItem.update({ where: { id: i.id }, data: i.moved ? { ...i.data, sectionId } : i.data, select: { id: true } })).id
                : i.id)
            : (await tx.checkItem.create({ data: { ...i.data!, sectionId, ...(i.was && !taken.has(i.was) ? { id: i.was } : {}) }, select: { id: true } })).id
          items.push(itemId)
        }
        saved.push({ id: sectionId, items })
      }
      // Last: a task moved out of a section that is going must have left it first (tasks go with their section).
      if (plan.removedSections > 0) {
        await tx.checkSection.deleteMany({ where: { templateId: tpl.id, id: { in: plan.removeSections } } })
      }
      // Only changed rows are written now, but a first save or a pasted list
      // can still be one query per task over Neon; the 5 s default is too tight.
    }, { timeout: 20_000 })
    // New hours can put a check that already closed itself back inside its
    // window (a fixed holiday close, a later due time): open it again. Only
    // asked when an hours field changed; a list edit cannot reopen anything.
    let reopened = 0
    if (plan.hours) {
      const window = await prisma.checkTemplate.findUniqueOrThrow({ where: { id: tpl.id }, select: WINDOW_SELECT })
      reopened = await reopenAfterHoursChange({ storeId: input.storeId, kind: input.kind, window, now: new Date() })
    }
    await revalidateChecks()
    const message = reopened > 0
      ? "Saved. The check that had closed itself is open again under the new hours."
      : "Saved. Crew see the new list straight away."
    return { ok: true, message, saved }
  } catch (err) {
    return fail(err)
  }
}

/**
 * Removes one section and its tasks straight away, with no Save. Past checks
 * keep their own copy of each task (CheckMark text, submission content), so
 * history and the Report tab are unchanged. The check's other sections keep
 * their order.
 */
export async function removeChecklistSection(input: { storeId: string; kind: string; sectionId: string }): Promise<ActionResult> {
  try {
    const kind = KIND.parse(input.kind)
    const sectionId = z.string().min(1).max(40).parse(input.sectionId)
    await requireOwnerStore(input.storeId)
    const tpl = await prisma.checkTemplate.findUnique({
      where: { storeId_kind: { storeId: input.storeId, kind } },
      select: {
        id: true,
        enabled: true,
        sections: { orderBy: { position: "asc" }, select: { id: true, enabled: true, _count: { select: { items: true } } } },
      },
    })
    if (!tpl || !tpl.sections.some((s) => s.id === sectionId)) {
      return { ok: false, error: "That section is already gone. Reload the page." }
    }
    const rest = tpl.sections.filter((s) => s.id !== sectionId)
    if (rest.length === 0 || !rest.some((s) => s._count.items > 0)) {
      return { ok: false, error: "A check needs at least one task, so this section can't go." }
    }
    if (tpl.enabled && !rest.some((s) => s.enabled && s._count.items > 0)) {
      return { ok: false, error: "This is the only section crew see. Switch another one on first, or turn the whole check off." }
    }
    await prisma.$transaction([
      // Items go with the section (onDelete: Cascade).
      prisma.checkSection.delete({ where: { id: sectionId } }),
      ...rest.map((s, position) => prisma.checkSection.update({ where: { id: s.id }, data: { position } })),
    ])
    await revalidateChecks()
    return { ok: true, message: "Section removed." }
  } catch (err) {
    return fail(err)
  }
}

/** What one store's list became: the ids of its new rows, in the source's order. */
type CopiedList = { storeId: string; saved: SavedChecklistIds }
/** The list as it was copied, for the editor to show at those stores. */
type CopiedSections = Array<{
  nameEn: string
  nameEs: string
  enabled: boolean
  items: Array<{ en: string; es: string; photoRequired: boolean; helpEn: string; helpEs: string; helpPhotos: string[]; helpTicks: boolean }>
}>

/**
 * Copies one store's checklist (window and items) onto other stores: every
 * other active store in the account, or only `toStoreIds` when given (ids
 * outside the account are ignored, never written). `copied` names the stores
 * that got it, also when a later one failed, so the open editor (which holds
 * every store's list) shows and saves what each store has now.
 */
export async function copyChecklistToOtherStores(input: { storeId: string; kind: string; toStoreIds?: string[] }): Promise<ActionResult & { copied?: CopiedList[]; sections?: CopiedSections }> {
  const copied: CopiedList[] = []
  let sections: CopiedSections = []
  try {
    const kind = KIND.parse(input.kind)
    const only = input.toStoreIds === undefined ? undefined : z.array(z.string().min(1).max(40)).max(50).parse(input.toStoreIds)
    if (only && only.length === 0) return { ok: false, error: "Pick at least one store to copy to." }
    await requireOwnerStore(input.storeId)
    const source = await prisma.checkTemplate.findUnique({
      where: { storeId_kind: { storeId: input.storeId, kind } },
      include: { sections: { orderBy: { position: "asc" }, include: { items: { orderBy: { position: "asc" } } } }, store: { select: { accountId: true } } },
    })
    if (!source) return { ok: false, error: "Nothing to copy yet" }
    const targets = await prisma.store.findMany({
      where: { accountId: source.store.accountId, isActive: true, id: only ? { in: only.filter((id) => id !== input.storeId) } : { not: input.storeId } },
      select: { id: true },
    })
    sections = source.sections.map((s) => ({
      nameEn: s.nameEn,
      nameEs: s.nameEs ?? "",
      enabled: s.enabled,
      items: s.items.map((i) => ({
        en: i.textEn,
        es: i.textEs ?? "",
        photoRequired: i.photoRequired,
        // The photos stay where they are; every store in the account may show them.
        helpEn: i.helpEn ?? "",
        helpEs: i.helpEs ?? "",
        helpPhotos: i.helpPhotos,
        helpTicks: i.helpTicks,
      })),
    }))
    for (const t of targets) {
      const existing = await prisma.checkTemplate.findUnique({
        where: { storeId_kind: { storeId: t.id, kind } },
        select: { id: true, enabled: true },
      })
      if (!existing) {
        await prisma.checkTemplate.create({
          data: { storeId: t.id, kind, opensAtMin: source.opensAtMin, dueAtMin: source.dueAtMin, graceMin: source.graceMin },
        })
      }
      const r = await saveChecklist({
        storeId: t.id,
        kind,
        opensAtMin: source.opensAtMin,
        submitFromMin: source.submitFromMin ?? source.opensAtMin,
        dueAtMin: source.dueAtMin,
        dueByWeekday: source.dueByWeekday,
        graceMin: source.graceMin,
        thanksgivingOff: source.thanksgivingOff,
        thanksgivingOpensMin: source.thanksgivingOpensMin,
        thanksgivingDueMin: source.thanksgivingDueMin,
        christmasOff: source.christmasOff,
        christmasOpensMin: source.christmasOpensMin,
        christmasDueMin: source.christmasDueMin,
        // Copying a list never switches the check on or off at another store.
        enabled: existing ? existing.enabled : source.enabled,
        sections,
      })
      if (!r.ok) return { ok: false, error: r.error, copied, sections }
      if ("saved" in r) copied.push({ storeId: t.id, saved: r.saved })
    }
    await revalidateChecks()
    return { ok: true, message: `Copied to ${targets.length} other store${targets.length === 1 ? "" : "s"}.`, copied, sections }
  } catch (err) {
    return { ...fail(err), copied, sections }
  }
}

const RepeatFields = {
  text: text(MAX_EXTRA_TASK_CHARS, "A task").min(1, "Say what needs doing"),
  photoRequired: z.boolean(),
  weekdays: z.array(z.number().int().min(0).max(6)).max(7).transform((d) => [...new Set(d)].sort()),
  monthDay: z.number().int().min(1).max(31).nullable(),
}
/** Certain weekdays, or one day a month: never both, never neither. */
const oneRule = (r: { weekdays: number[]; monthDay: number | null }) => (r.monthDay === null) === r.weekdays.length > 0
const NewRepeat = z
  .object({ ...RepeatFields, id: z.string().refine(isMessageId, "Bad request"), kind: KIND, storeId: z.string().min(1), everyStore: z.boolean().default(false) })
  .refine(oneRule, "Pick at least one day")
const RepeatChange = z.object({ ...RepeatFields, id: z.string().min(1).max(40) }).refine(oneRule, "Pick at least one day")

/** Crew read it in their language; the slow part, so it runs after the answer. */
function translateRepeats(ids: string[], words: string, userId: string) {
  after(async () => {
    try {
      const r = await translateCheckMessage(words, userId)
      if (!r) return
      // Only while it still says these words: a later change has its own translation.
      await prisma.checkRepeat.updateMany({ where: { id: { in: ids }, text: words }, data: r })
      await revalidateChecks()
    } catch (err) {
      logger.error("[checks.repeats] translation failed", err)
    }
  })
}

/**
 * A task that is on a check's list on certain days only, at one store or
 * (`everyStore`) at every open one (each gets its own copy, changed on its own). It starts with the
 * check crew are on or open next. Sent twice with the same id, it is saved once.
 * `first` is the first day it is on the list at the first store.
 */
export async function addCheckRepeat(raw: z.input<typeof NewRepeat>): Promise<{ ok: true; first: string | null } | { ok: false; error: string }> {
  try {
    const r = NewRepeat.parse(raw)
    const session = await getSession()
    if (!session) throw new Error("Unauthorized")
    await requireOwnerStore(r.storeId)
    // A store not open yet has nobody to do it.
    const others = r.everyStore ? (await getAccountStores(session.user.accountId)).filter((s) => s.id !== r.storeId && s.lifecycleStage !== "pre_open") : []
    const storeIds = [r.storeId, ...others.map((s) => s.id)]
    const now = new Date()
    const starts = await Promise.all(storeIds.map((id) => nextCheckDay({ id, accountId: session.user.accountId }, r.kind, now)))
    const rows = storeIds.map((storeId, i) => ({
      id: i === 0 ? r.id : `m${createHash("sha256").update(`${r.id}:${storeId}`).digest("hex").slice(0, 24)}`,
      storeId,
      kind: r.kind,
      text: r.text,
      photoRequired: r.photoRequired,
      weekdays: r.weekdays,
      monthDay: r.monthDay,
      startsOn: dayToDb(starts[i]),
      userId: session.user.id,
    }))
    const { count } = await prisma.checkRepeat.createMany({ data: rows, skipDuplicates: true })
    // Sent again after a lost answer, perhaps with the words or days fixed: the last send wins.
    if (count < rows.length) {
      await prisma.checkRepeat.updateMany({
        where: { id: { in: rows.map((x) => x.id) }, userId: session.user.id, endsOn: null, store: { accountId: session.user.accountId } },
        data: { text: r.text, lang: null, translation: null, photoRequired: r.photoRequired, weekdays: r.weekdays, monthDay: r.monthDay },
      })
    }
    await revalidateChecks()
    translateRepeats(rows.map((x) => x.id), r.text, session.user.id)
    return { ok: true, first: nextDue({ weekdays: r.weekdays, monthDay: r.monthDay, startsOn: starts[0], endsOn: null }, starts[0]) }
  } catch (err) {
    const f = fail(err)
    return { ok: false, error: f.ok ? "" : f.error }
  }
}

/** One repeating task of the caller's account, with the check day crew are on or open next. */
async function ownRepeat(id: string, now: Date) {
  const session = await getSession()
  if (!session) throw new Error("Unauthorized")
  const accountId = session.user.accountId
  const row = await prisma.checkRepeat.findFirst({
    where: { id, store: { accountId } },
    select: { id: true, storeId: true, kind: true, text: true, lang: true, translation: true, endsOn: true },
  })
  if (!row) throw new Error("Store not found")
  await requireOwnerStore(row.storeId)
  const day = await nextCheckDay({ id: row.storeId, accountId }, row.kind as "MORNING" | "EVENING", now)
  // Done on that check already: it stays on that day's list, so the tick and its photo stay on the record.
  const mark = await prisma.checkMark.findFirst({
    where: { itemId: row.id, businessDate: dayToDb(day), store: { accountId } },
    orderBy: [{ at: "desc" }, { id: "desc" }],
    select: { done: true },
  })
  return { row, user: session.user, day, ticked: mark?.done === true }
}

/** Changes its words, its days or its photo, from the list crew are on now. Checks already sent keep what crew saw. */
export async function changeCheckRepeat(raw: z.input<typeof RepeatChange>): Promise<ActionResult> {
  try {
    const { id, ...r } = RepeatChange.parse(raw)
    const { row, user, day, ticked } = await ownRepeat(id, new Date())
    if (row.endsOn) return { ok: false, error: "This task was already stopped. Refresh the page." }
    // The form shows Spanish words in English. Left as shown, the owner's own words stay.
    const shown = row.lang === "es" ? (row.translation ?? row.text) : row.text
    const reworded = r.text !== shown
    const words = reworded ? { text: r.text, lang: null, translation: null } : { text: row.text, lang: row.lang, translation: row.translation }
    const rule = { photoRequired: r.photoRequired, weekdays: r.weekdays, monthDay: r.monthDay }
    let saved = row.id
    if (ticked && !isDue({ ...rule, startsOn: day, endsOn: null }, day)) {
      // Done today, but the new days leave today out: the old rule ends after today and the new one follows it.
      const next = dayToDb(addDays(day, 1))
      saved = newMessageId()
      await prisma.$transaction([
        prisma.checkRepeat.update({ where: { id: row.id }, data: { endsOn: next } }),
        prisma.checkRepeat.create({ data: { id: saved, storeId: row.storeId, kind: row.kind, ...words, ...rule, startsOn: next, userId: user.id } }),
      ])
    } else {
      await prisma.checkRepeat.update({ where: { id: row.id }, data: { ...words, ...rule } })
    }
    await revalidateChecks()
    if (reworded) translateRepeats([saved], r.text, user.id)
    return { ok: true }
  } catch (err) {
    return fail(err)
  }
}

/** Takes it off the list from the check crew are on now, or from the next one when they already did it. The row stays, so past days still know it. */
export async function stopCheckRepeat(input: { id: string }): Promise<ActionResult> {
  try {
    const { row, day, ticked } = await ownRepeat(input.id, new Date())
    if (!row.endsOn) {
      await prisma.checkRepeat.update({ where: { id: row.id }, data: { endsOn: dayToDb(ticked ? addDays(day, 1) : day) } })
      await revalidateChecks()
    }
    return { ok: true }
  } catch (err) {
    return fail(err)
  }
}

/** How far ahead a day can be marked closed. */
const MAX_DAYS_AHEAD = 366

/** Mark one store closed (or open again) for one day, today or ahead. */
export async function setStoreClosed(input: { storeId: string; day: string; closed: boolean }): Promise<ActionResult> {
  return setStoresClosed({ storeIds: [input.storeId], day: input.day, closed: input.closed })
}

/**
 * Mark stores closed for a day, or open again. The day can be ahead (Christmas,
 * set the week before): its checks then never open, never count as missed and
 * never raise an alert.
 *
 * With `closesAtMin` (minutes after midnight, 1080 for 6 pm) the stores close
 * early instead: their checks run as usual, and the next nightly forecast
 * keeps only the hours they are open. A day is one or the other, and opening
 * it again clears both.
 */
export async function setStoresClosed(input: {
  storeIds: string[]
  day: string
  closed: boolean
  closesAtMin?: number
}): Promise<ActionResult> {
  try {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(input.day) || Number.isNaN(dayToDb(input.day).getTime())) {
      return { ok: false, error: "Bad date" }
    }
    if (input.day > addDays(todayLA(new Date()), MAX_DAYS_AHEAD)) return { ok: false, error: "Pick a day within the next year" }
    const storeIds = [...new Set(input.storeIds)]
    if (storeIds.length === 0 || storeIds.length > 50) return { ok: false, error: "Pick a store" }
    const { closesAtMin } = input
    if (closesAtMin !== undefined && !(closesAtMin % 60 === 0 && closesAtMin >= 6 * 60 && closesAtMin < 24 * 60)) {
      return { ok: false, error: "Pick a closing time" }
    }
    await Promise.all(storeIds.map((id) => requireOwnerStore(id)))
    const businessDate = dayToDb(input.day)
    const those = { where: { storeId: { in: storeIds }, businessDate } }
    if (input.closed && closesAtMin !== undefined) {
      await prisma.$transaction([
        prisma.checkClosure.deleteMany(those),
        prisma.earlyClose.deleteMany(those),
        prisma.earlyClose.createMany({ data: storeIds.map((storeId) => ({ storeId, businessDate, closesAtMin })) }),
      ])
    } else if (input.closed) {
      await prisma.$transaction([
        prisma.earlyClose.deleteMany(those),
        prisma.checkClosure.createMany({
          data: storeIds.map((storeId) => ({ storeId, businessDate })),
          skipDuplicates: true,
        }),
      ])
      // A missed alert raised before the owner said "closed" no longer applies.
      await prisma.alert.updateMany({
        where: {
          storeId: { in: storeIds },
          source: "STORE_CHECK",
          // Not the crew PIN alerts, which share the source.
          dedupeKey: { startsWith: "STORE_CHECK:" },
          occurredOn: businessDate,
          status: "OPEN",
        },
        data: { status: "DISMISSED", explanation: CLOSED_DAY_NOTE },
      })
    } else {
      await prisma.$transaction([prisma.checkClosure.deleteMany(those), prisma.earlyClose.deleteMany(those)])
    }
    await revalidateChecks()
    return { ok: true }
  } catch (err) {
    return fail(err)
  }
}

/**
 * Pause or resume a store's checks while the owner trains crew. While paused,
 * no check counts as missed or late, nothing reaches Needs you or the report
 * email, and the crew page is practice. On resume, every tick and PIN start
 * made during the pause is cleared: it was practice, and leaving it would
 * hand the next real check a list that is already half ticked.
 */
export async function setChecksPaused(input: { storeId: string; paused: boolean }): Promise<ActionResult> {
  try {
    await requireOwnerStore(input.storeId)
    const open = await prisma.checkPause.findFirst({
      where: { storeId: input.storeId, resumedAt: null },
      select: { id: true, pausedAt: true },
      orderBy: { pausedAt: "asc" },
    })
    if (input.paused) {
      if (!open) await prisma.checkPause.create({ data: { storeId: input.storeId } })
    } else if (open) {
      const practice = { storeId: input.storeId, at: { gte: open.pausedAt } }
      const shots = await prisma.checkMark.findMany({ where: { ...practice, photoKey: { not: null } }, select: { photoKey: true } })
      await prisma.$transaction([
        // Every open pause, in case a double click opened two.
        prisma.checkPause.updateMany({ where: { storeId: input.storeId, resumedAt: null }, data: { resumedAt: new Date() } }),
        prisma.checkMark.deleteMany({ where: practice }),
        prisma.checkStart.deleteMany({ where: { storeId: input.storeId, startedAt: { gte: open.pausedAt } } }),
      ])
      // Practice photos go with their ticks: nothing would find them again.
      if (shots.length > 0) after(() => deleteCheckObjects(shots.flatMap((s) => [s.photoKey!, checkThumbKey(s.photoKey!)])))
    }
    await revalidateChecks()
    revalidatePath("/dashboard/stores", "layout")
    revalidatePath("/m/stores", "layout")
    return { ok: true, message: input.paused ? "Checks paused." : "Checks are back on." }
  } catch (err) {
    return fail(err)
  }
}

// ─── Crew ───────────────────────────────────────────────────────────────────

const CrewInput = z.object({
  firstName: text(40, "First name").min(1, "First name is required"),
  lastName: text(40, "Last name"),
  email: z.union([z.literal(""), z.string().trim().email("That email doesn't look right").max(120)]),
  phone: z
    .string()
    .trim()
    .max(30)
    .refine((p) => p === "" || normalizeUsPhone(p) !== null, "That doesn't look like a US mobile number")
    .transform((p) => (p === "" ? null : normalizeUsPhone(p)))
    // Left out means "don't touch", so a caller that predates the field never clears it.
    .optional(),
  pin: z.union([
    z.literal(""),
    z
      .string()
      .regex(/^\d{4}$/, "A PIN is exactly 4 digits")
      .refine((p) => !isWeakPin(p), "Too easy to guess. Skip repeats like 1111 and runs like 1234."),
  ]),
})

async function crewInAccount(crewId: string) {
  const crew = await prisma.crewMember.findUnique({
    where: { id: crewId },
    select: { id: true, storeId: true, firstName: true, email: true, pin: true, active: true, store: { select: { name: true, checkCode: true } } },
  })
  if (!crew) throw new Error("Store not found")
  await requireOwnerStore(crew.storeId)
  return crew
}

async function takenPins(storeId: string, exceptId?: string): Promise<Set<string>> {
  const rows = await prisma.crewMember.findMany({
    where: { storeId, pin: { not: null }, ...(exceptId ? { id: { not: exceptId } } : {}) },
    select: { pin: true },
  })
  return new Set(rows.map((r) => r.pin!))
}

export async function addCrewMember(raw: { storeId: string } & z.input<typeof CrewInput>): Promise<ActionResult> {
  try {
    const input = CrewInput.parse(raw)
    await requireOwnerStore(raw.storeId)
    const taken = await takenPins(raw.storeId)
    if (input.pin && taken.has(input.pin)) return { ok: false, error: "Someone at this store already has that PIN" }
    const pin = input.pin || pickPin(taken)
    await prisma.crewMember.create({
      data: {
        storeId: raw.storeId,
        source: "MANUAL",
        firstName: input.firstName,
        lastName: input.lastName || null,
        email: input.email || null,
        phone: input.phone,
        pin,
      },
    })
    await revalidateChecks()
    return { ok: true, message: `Added. PIN ${pin}.` }
  } catch (err) {
    if (isUniqueViolation(err)) return { ok: false, error: "Someone at this store already has that PIN" }
    return fail(err)
  }
}

export async function updateCrewMember(raw: { crewId: string } & z.input<typeof CrewInput>): Promise<ActionResult> {
  try {
    const input = CrewInput.parse(raw)
    const crew = await crewInAccount(raw.crewId)
    if (input.pin && input.pin !== crew.pin) {
      if (!crew.active) return { ok: false, error: "Turn this person on before giving them a PIN" }
      const taken = await takenPins(crew.storeId, crew.id)
      if (taken.has(input.pin)) return { ok: false, error: "Someone at this store already has that PIN" }
    }
    await prisma.crewMember.update({
      where: { id: crew.id },
      data: {
        firstName: input.firstName,
        lastName: input.lastName || null,
        email: input.email || null,
        phone: input.phone,
        ...(input.pin && crew.active ? { pin: input.pin } : {}),
      },
    })
    await revalidateChecks()
    return { ok: true, message: "Saved." }
  } catch (err) {
    if (isUniqueViolation(err)) return { ok: false, error: "Someone at this store already has that PIN" }
    return fail(err)
  }
}

export async function setCrewActive(input: { crewId: string; active: boolean }): Promise<ActionResult> {
  try {
    const crew = await crewInAccount(input.crewId)
    if (input.active === crew.active) return { ok: true }
    if (input.active) {
      const pin = pickPin(await takenPins(crew.storeId, crew.id))
      await prisma.crewMember.update({ where: { id: crew.id }, data: { active: true, inactiveReason: null, pin } })
      await revalidateChecks()
      return { ok: true, message: `Turned on with PIN ${pin}.` }
    }
    await prisma.crewMember.update({
      where: { id: crew.id },
      // Inventory goes off with the PIN: turning them back on is a new PIN and a new decision.
      data: { active: false, inactiveReason: OWNER_OFF, pin: null, canCount: false },
    })
    await revalidateChecks()
    return { ok: true, message: "Turned off. Their PIN no longer works." }
  } catch (err) {
    return fail(err)
  }
}

/**
 * Lets this person count inventory with their PIN at the store's count link
 * (`/checks/<code>/count`), or stops it. Off for everyone until the owner
 * turns it on. Switching it off takes effect on their next save: the count
 * routes re-read this on every request.
 */
export async function setCrewCanCount(input: { crewId: string; canCount: boolean }): Promise<ActionResult> {
  try {
    const crew = await crewInAccount(input.crewId)
    if (input.canCount && (!crew.active || !crew.pin)) {
      return { ok: false, error: "Turn this person on first, so they have a PIN" }
    }
    await prisma.crewMember.update({ where: { id: crew.id }, data: { canCount: Boolean(input.canCount) } })
    await revalidateChecks()
    return {
      ok: true,
      message: input.canCount ? `${crew.firstName} can count inventory.` : `${crew.firstName} can no longer count inventory.`,
    }
  } catch (err) {
    return fail(err)
  }
}

export async function emailCrewPin(input: { crewId: string }): Promise<ActionResult> {
  try {
    const crew = await crewInAccount(input.crewId)
    if (!crew.active || !crew.pin) return { ok: false, error: "This person has no PIN" }
    if (!crew.email) return { ok: false, error: "Add an email first" }
    const sent = await sendPinEmail({
      to: crew.email,
      firstName: crew.firstName,
      storeName: crew.store.name,
      pin: crew.pin,
      link: crew.store.checkCode ? checkLink(crew.store.checkCode) : "",
    })
    if (!sent.ok) return { ok: false, error: sent.reason }
    await prisma.crewMember.update({ where: { id: crew.id }, data: { pinEmailedAt: new Date() } })
    await revalidateChecks()
    return { ok: true, message: `Sent to ${crew.email}.` }
  } catch (err) {
    return fail(err)
  }
}

/**
 * Pulls the store's roster from Harri, then hands out and takes back PINs.
 * The Harri call can fail (expired login, Harri down); the PIN sync still
 * runs on the roster already stored, and the message says which happened.
 */
export async function syncStoreCrew(input: { storeId: string }): Promise<ActionResult> {
  try {
    await requireOwnerStore(input.storeId)
    let harriNote = ""
    const brands = await prisma.harriBrand.findMany({ where: { storeId: input.storeId, active: true }, select: { brandId: true } })
    if (brands.length > 0) {
      try {
        // The roster refresh only looks up people it has already seen in
        // shifts or clock alerts. A store linked to Harri today has neither,
        // so pull the last eight weeks of schedule (and the published weeks
        // ahead) first; otherwise its first sync finds nobody.
        const { runHarriScheduleSync } = await import("@/lib/harri-schedule-sync")
        const day = 24 * 60 * 60 * 1000
        // It throws when not one week came back; the staff list may still load.
        const noSchedule = " Harri didn't send this store's schedule, so its crew may be missing. Check the Harri login can see this location."
        await runHarriScheduleSync({
          storeId: input.storeId,
          startDate: new Date(Date.now() - 56 * day),
          endDate: new Date(Date.now() + 14 * day),
          triggeredBy: "manual",
        }).catch((err) => {
          console.warn("[checks.sync] Harri schedule failed", err)
          harriNote = noSchedule
        })
        const { refreshHarriEmployees } = await import("@/lib/harri-employee-sync")
        for (const b of brands) {
          await refreshHarriEmployees({ storeId: input.storeId, brandId: b.brandId, triggeredBy: "manual" })
        }
      } catch (err) {
        console.warn("[checks.sync] Harri refresh failed", err)
        harriNote = " Harri didn't answer, so this used the roster from the last sync."
      }
    }
    const r = await syncCrewFromHarri(input.storeId)
    await revalidateChecks()
    const parts = [
      r.added && `${r.added} added`,
      r.reactivated && `${r.reactivated} back`,
      r.deactivated && `${r.deactivated} turned off`,
      r.updated && `${r.updated} updated`,
    ].filter(Boolean)
    return { ok: true, message: `${parts.length ? parts.join(", ") : "No changes"}.${harriNote}` }
  } catch (err) {
    return fail(err)
  }
}

/** A new poster link for the store. Every poster printed before stops working. */
export async function rotateCheckLink(input: { storeId: string }): Promise<ActionResult> {
  try {
    const store = await requireOwnerStore(input.storeId)
    await prisma.store.update({ where: { id: store.id }, data: { checkCode: newCheckCode(store.name) } })
    await revalidateChecks()
    return { ok: true, message: "New link made. Print the new poster; the old one no longer works." }
  } catch (err) {
    return fail(err)
  }
}


const EmailList = z.array(z.string().trim().toLowerCase().email("One of those isn't an email address")).max(10)

/** Who gets the email for every submitted check, for the whole account. */
export async function saveCheckReportEmails(input: { emails: string[] }): Promise<ActionResult> {
  try {
    const session = await getSession()
    if (!session?.user) throw new Error("Unauthorized")
    if (!hasOwnerAccess(session.user.role)) throw new Error("Forbidden")
    const emails = [...new Set(EmailList.parse(input.emails.filter((e) => e.trim())))]
    await prisma.account.update({ where: { id: session.user.accountId }, data: { checkReportEmails: emails } })
    await revalidateChecks()
    return { ok: true, message: emails.length === 0 ? "Check emails are off." : `Saved. ${emails.length} address${emails.length === 1 ? "" : "es"} get every check.` }
  } catch (err) {
    return fail(err)
  }
}

const KeepDays = z
  .number()
  .int("Whole days only")
  .min(MIN_PHOTO_KEEP_DAYS, `Keep photos at least ${MIN_PHOTO_KEEP_DAYS} days`)
  .max(MAX_PHOTO_KEEP_DAYS, `At most ${MAX_PHOTO_KEEP_DAYS} days`)
  .nullable()

/**
 * How many days crew check photos are kept before the nightly cleanup deletes
 * them from storage, for the whole account. Null keeps them forever.
 */
export async function saveCheckPhotoKeepDays(input: { days: number | null }): Promise<ActionResult> {
  try {
    const session = await getSession()
    if (!session?.user) throw new Error("Unauthorized")
    if (!hasOwnerAccess(session.user.role)) throw new Error("Forbidden")
    const days = KeepDays.parse(input.days)
    await prisma.account.update({ where: { id: session.user.accountId }, data: { checkPhotoKeepDays: days } })
    await revalidateChecks()
    return {
      ok: true,
      message: days === null ? "Saved. Check photos are kept forever." : `Saved. Photos older than ${days} days are deleted each night.`,
    }
  } catch (err) {
    return fail(err)
  }
}

const ReviewInput = z.object({
  markId: z.string().min(1).max(40),
  verdict: z.enum(["ok", "redo"]),
  note: text(200, "The note").optional(),
})

/**
 * The owner looks at a check photo. "ok" says it looks good. "redo" sends the
 * task back: while the check is open it is unticked on every crew phone with
 * the owner's note; once the check has closed, the record marks the task
 * missed. Either way the photo stays in the log with what the owner said.
 */
/**
 * Turns one task on a record back to not done. Matches on the task id when the
 * record has one (from 2026-11-11); older records match on the task's wording
 * in its section, and only when exactly one task there has that wording.
 */
function sendBack(content: SubmissionContent, mark: { itemId: string; itemText: string; sectionName: string }): boolean {
  const all = content.sections.flatMap((s) => s.items.map((i) => ({ s, i })))
  let hits = all.filter(({ i }) => i.itemId === mark.itemId)
  if (hits.length === 0) {
    hits = all.filter(({ s, i }) => !i.itemId && i.text === mark.itemText && s.name === mark.sectionName)
    if (hits.length !== 1) return false
  }
  let changed = false
  for (const { i } of hits) {
    if (!i.done) continue
    i.done = false
    i.flag = null
    i.by = null
    i.at = null
    i.photo = false
    changed = true
  }
  return changed
}

function flaggedIn(content: SubmissionContent): number {
  return content.sections.reduce((n, s) => n + s.items.filter((i) => i.done && i.flag).length, 0)
}

/** A photo sent back is a comment on that task, so it is in the check's conversation as well. */
async function sayRedo(r: {
  mark: { storeId: string; kind: string; itemId: string; itemText: string }
  accountId: string
  userId: string
  name: string
  note: string
  now: Date
}) {
  try {
    const store = { id: r.mark.storeId, accountId: r.accountId }
    const kind = KIND.parse(r.mark.kind)
    const said = await saveCheckMessage({
      id: newMessageId(),
      store,
      kind,
      day: await nextCheckDay(store, kind, r.now),
      from: { owner: true, userId: r.userId, name: r.name },
      text: r.note ? `Please take this photo again. ${r.note}` : "Please take this photo again.",
      item: { id: r.mark.itemId, en: r.mark.itemText, es: null },
    })
    after(said.translate)
  } catch (err) {
    // The photo is already sent back; only the copy in the conversation is not.
    console.error("[checks.action] redo not added to the conversation", err)
  }
}

export async function reviewCheckPhoto(raw: z.input<typeof ReviewInput>): Promise<ActionResult> {
  try {
    const input = ReviewInput.parse(raw)
    const session = await getSession()
    if (!session?.user) throw new Error("Unauthorized")
    if (!hasOwnerAccess(session.user.role)) throw new Error("Forbidden")
    const mark = await prisma.checkMark.findFirst({
      where: { id: input.markId, photoKey: { not: null }, photoPurgedAt: null, store: { accountId: session.user.accountId } },
      select: {
        id: true, storeId: true, kind: true, businessDate: true, itemId: true, itemText: true, sectionName: true,
        photoKey: true, done: true, review: true,
      },
    })
    if (!mark) return { ok: false, error: "That photo is no longer there." }
    await requireOwnerStore(mark.storeId)
    if (mark.review === "redo") return { ok: false, error: "This photo was already sent back." }
    // Only the tick that stands can be judged: a newer tick or untick on the task
    // (crew redid it, or someone else sent it back) makes this photo old news.
    const latest = await prisma.checkMark.findFirst({
      where: { storeId: mark.storeId, kind: mark.kind, businessDate: mark.businessDate, itemId: mark.itemId },
      orderBy: [{ at: "desc" }, { id: "desc" }],
      select: { id: true },
    })
    if (!mark.done || latest?.id !== mark.id) {
      return { ok: false, error: "This task changed since the photo was taken. Refresh to see the latest." }
    }
    const who = session.user.name?.trim() || "Owner"
    const now = new Date()

    if (input.verdict === "ok") {
      await prisma.checkMark.update({
        where: { id: mark.id },
        data: { review: "ok", reviewNote: null, reviewedBy: who, reviewedAt: now },
      })
      await revalidateChecks()
      return { ok: true, message: "Marked as looking good." }
    }

    const note = input.note?.trim() ? `Redo: ${input.note.trim()}` : "Redo: sent back by the owner"
    await prisma.$transaction(async (tx) => {
      // Guarded on review, so a double tap writes one untick, not two.
      const claimed = await tx.checkMark.updateMany({
        // NULL is not "not redo" in SQL, so a photo never looked at needs its own arm.
        where: { id: mark.id, OR: [{ review: null }, { review: { not: "redo" } }] },
        data: { review: "redo", reviewNote: input.note?.trim() || null, reviewedBy: who, reviewedAt: now },
      })
      if (claimed.count === 0) return
      // The untick every crew phone reads: the task is open again, with why.
      await tx.checkMark.create({
        data: {
          storeId: mark.storeId,
          kind: mark.kind,
          businessDate: mark.businessDate,
          itemId: mark.itemId,
          itemText: mark.itemText,
          sectionName: mark.sectionName,
          done: false,
          note,
          crewMemberId: null,
          crewName: who,
          at: now,
        },
      })
    })

    // The record, if the check has one. The window is closed first (after the
    // untick, so a window that ends between the two still gets the redo on its
    // record: a close ignores marks after its end and would keep the task done).
    const day = mark.businessDate.toISOString().slice(0, 10)
    await loadCheckGrid({ accountId: session.user.accountId, storeIds: [mark.storeId], fromDay: day, toDay: day, now })
    const sub = await prisma.$transaction(async (tx) => {
      const sub = await tx.checkSubmission.findFirst({
        where: { storeId: mark.storeId, kind: mark.kind, businessDate: mark.businessDate, store: { accountId: session.user.accountId } },
        select: { id: true, content: true },
      })
      if (!sub) return null
      const content = sub.content as SubmissionContent
      const hit = sendBack(content, mark)
      if (hit) {
        await tx.checkSubmission.update({ where: { id: sub.id }, data: { content, flaggedCount: flaggedIn(content) } })
        if (mark.photoKey) await tx.checkPhoto.deleteMany({ where: { submissionId: sub.id, storageKey: mark.photoKey } })
      }
      return sub
    })
    await sayRedo({ mark, accountId: session.user.accountId, userId: session.user.id, name: who, note: input.note?.trim() ?? "", now })
    await revalidateChecks()
    return { ok: true, message: sub ? "Sent back. The task now counts as missed." : "Sent back. Crew see it open again with your note." }
  } catch (err) {
    return fail(err)
  }
}

const ReviewManyInput = z.object({
  markIds: z.array(z.string().min(1).max(40)).min(1).max(200),
  // Only "looks good" comes in bulk: a redo carries its own note and rewrites the record, one at a time.
  verdict: z.literal("ok"),
})

/**
 * "All the rest look good": the same checks as `reviewCheckPhoto`'s "ok" for
 * every photo, then one write and one revalidation, so a clean night is one
 * save and one render instead of one per photo. All or nothing: if any id is
 * not a photo in the caller's account, or any photo was sent back or is no
 * longer the tick that stands, nothing is written.
 */
export async function reviewCheckPhotos(raw: z.input<typeof ReviewManyInput>): Promise<ActionResult> {
  try {
    const input = ReviewManyInput.parse(raw)
    const ids = [...new Set(input.markIds)]
    const session = await getSession()
    if (!session?.user) throw new Error("Unauthorized")
    if (!hasOwnerAccess(session.user.role)) throw new Error("Forbidden")
    const marks = await prisma.checkMark.findMany({
      where: { id: { in: ids }, photoKey: { not: null }, photoPurgedAt: null, store: { accountId: session.user.accountId } },
      select: { id: true, storeId: true, kind: true, businessDate: true, itemId: true, done: true, review: true },
    })
    if (marks.length !== ids.length) return { ok: false, error: "A photo is no longer there. Refresh to see the latest." }
    if (marks.some((m) => m.review === "redo")) return { ok: false, error: "A photo was already sent back. Refresh to see the latest." }
    // The tick that stands on each task, in one read: newest first, so the first row per task wins.
    const others = await prisma.checkMark.findMany({
      where: {
        storeId: { in: [...new Set(marks.map((m) => m.storeId))] },
        kind: { in: [...new Set(marks.map((m) => m.kind))] },
        businessDate: { in: [...new Map(marks.map((m) => [m.businessDate.getTime(), m.businessDate])).values()] },
        itemId: { in: [...new Set(marks.map((m) => m.itemId))] },
        store: { accountId: session.user.accountId },
      },
      orderBy: [{ at: "desc" }, { id: "desc" }],
      select: { id: true, storeId: true, kind: true, businessDate: true, itemId: true },
    })
    const key = (m: { storeId: string; kind: string; businessDate: Date; itemId: string | null }) =>
      `${m.storeId}|${m.kind}|${m.businessDate.getTime()}|${m.itemId}`
    const latest = new Map<string, string>()
    for (const o of others) if (!latest.has(key(o))) latest.set(key(o), o.id)
    if (marks.some((m) => !m.done || latest.get(key(m)) !== m.id)) {
      return { ok: false, error: "A task changed since its photo was taken. Refresh to see the latest." }
    }
    const who = session.user.name?.trim() || "Owner"
    await prisma.checkMark.updateMany({
      // Guarded like the single redo, so a photo sent back in the meantime keeps its redo.
      where: { id: { in: ids }, OR: [{ review: null }, { review: { not: "redo" } }] },
      data: { review: "ok", reviewNote: null, reviewedBy: who, reviewedAt: new Date() },
    })
    await revalidateChecks()
    return { ok: true, message: `${ids.length} marked as looking good.` }
  } catch (err) {
    return fail(err)
  }
}
