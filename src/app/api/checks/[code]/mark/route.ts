import { after, NextRequest, NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { rateLimit } from "@/lib/rate-limit"
import { isProductPhotoContentType, putCheckPhoto, putCheckPhotoThumb } from "@/lib/blob"
import { findStoreByCode, loadCrewView } from "@/lib/checks/crew"
import { crewFromPass, markDecision } from "@/lib/checks/marks"
import { dayToDb } from "@/lib/checks/time"
import { bumpChecksGen } from "@/lib/checks/state-gate"
import { newMessageId } from "@/lib/checks/message-types"
import { saveCheckMessage } from "@/lib/checks/messages"
import { logger } from "@/lib/logger"
import { looksLikeImage, MAX_PHOTO_BYTES, MAX_THUMB_BYTES } from "@/lib/checks/photo"
import { noteSupplyFromCrew } from "@/lib/checks/supply-note"
import { readStepMarkId, stepMarkId, tickSteps } from "@/lib/checks/help"

/**
 * One tick, untick or note on the shared form, saved the moment crew tap.
 * Several people can work on the same check: each row carries who and when,
 * and everyone's phone picks it up on its next refresh.
 *
 * A photo task takes its photo here, with the tick, so the form on the
 * server is always the whole truth and submit uploads nothing.
 */
export const maxDuration = 30

/** A crew of four ticking fast on one store Wi-Fi stays well under this. */
const MARK_LIMIT = { limit: 120, windowMs: 60_000, identifyBy: "ip" as const }
const MAX_NOTE = 200
/** The optional small copy never holds up saving the tick for longer than this. */
const THUMB_WAIT_MS = 3_000

export async function POST(request: NextRequest, { params }: { params: Promise<{ code: string }> }) {
  const limited = await rateLimit(request, MARK_LIMIT)
  if (limited) return limited

  const { code } = await params
  const store = await findStoreByCode(code)
  if (!store) return NextResponse.json({ error: "This link is no longer in use." }, { status: 404 })

  let form: FormData
  try {
    form = await request.formData()
  } catch {
    return NextResponse.json({ error: "That didn't come through. Try again." }, { status: 400 })
  }

  const crew = await crewFromPass(store, String(form.get("pass") ?? ""))
  if (!crew) return NextResponse.json({ error: "Your PIN has timed out. Enter it again." }, { status: 401 })

  const now = new Date()
  const view = await loadCrewView(store, now)
  const active = view.open.find((a) => a.kind === crew.kind && a.day === crew.day)
  if (!active) {
    return NextResponse.json({ error: "This check is closed or already submitted.", view }, { status: 409 })
  }

  const rawId = String(form.get("itemId") ?? "")
  // A step inside a task with tickable how-to steps ("<task id>#<step>").
  const stepRef = readStepMarkId(rawId)
  const itemId = stepRef ? stepRef.itemId : rawId
  const section = active.sections.find((s) => s.items.some((i) => i.id === itemId))
  const item = section?.items.find((i) => i.id === itemId)
  if (!section || !item) {
    return NextResponse.json({ error: "The checklist changed. Here is the new one.", view }, { status: 409 })
  }
  const steps = item.help?.ticks ? tickSteps(item.help.en) : []
  if (stepRef && stepRef.k >= steps.length) {
    return NextResponse.json({ error: "The checklist changed. Here is the new one.", view }, { status: 409 })
  }
  if (stepRef) return markStep({ store, active, crew, item, section, steps, k: stepRef.k, done: form.get("done") === "1", seen: form.get("seen"), view })

  const done = form.get("done") === "1"
  const rawNote = form.get("note")
  const note = done && typeof rawNote === "string" && rawNote.trim() ? rawNote.trim().slice(0, MAX_NOTE) : null
  const file = form.get("photo")
  const hasFile = file instanceof File && file.size > 0
  if (done && item.photoRequired && !hasFile && !note) {
    return NextResponse.json({ error: "Take a photo to finish this task." }, { status: 400 })
  }

  // A phone a few seconds behind must not undo or re-credit someone else's
  // task: an untick names the mark it saw, and a tick on a finished task is
  // a no-op.
  const latest = await prisma.checkMark.findFirst({
    where: { storeId: store.id, kind: active.kind, businessDate: dayToDb(active.day), itemId: item.id, store: { accountId: store.accountId } },
    orderBy: [{ at: "desc" }, { id: "desc" }],
    select: { id: true, done: true, note: true, crewName: true, crewMemberId: true, photoKey: true },
  })
  // The same tick again: saved, but the answer never reached the phone.
  if (note && latest?.done && latest.note === note && latest.crewMemberId === crew.id && !(hasFile && !latest.photoKey)) {
    return NextResponse.json({ ok: true, view })
  }
  const seenRaw = form.get("seen")
  const seen = typeof seenRaw === "string" && seenRaw ? seenRaw : null
  const decision = markDecision(latest, { done, note, photo: hasFile, seen })
  if (decision === "keep") return NextResponse.json({ ok: true, view })
  if (decision === "stale") {
    return NextResponse.json(
      { error: `${latest?.crewName ?? "Someone"} just updated this task. Here is the latest list.`, view },
      { status: 409 },
    )
  }

  let photo: { key: string; type: string; size: number } | null = null
  if (done && hasFile) {
    if (file.size > MAX_PHOTO_BYTES) {
      return NextResponse.json({ error: "That photo is too large. Take it again." }, { status: 400 })
    }
    if (!isProductPhotoContentType(file.type) || !looksLikeImage(new Uint8Array(await file.slice(0, 12).arrayBuffer()))) {
      return NextResponse.json({ error: "That photo isn't an image the dashboard can store." }, { status: 400 })
    }
    try {
      const up = await putCheckPhoto(store.id, Buffer.from(await file.arrayBuffer()), file.type)
      photo = { key: up.pathname, type: file.type, size: up.size }
    } catch {
      return NextResponse.json({ error: "The photo didn't upload. Try again." }, { status: 502 })
    }
    // The phone's small copy, for the owner's thumbnails. Optional: a phone
    // that could not make one, or a failed save, only means the owner's page
    // loads the full photo for this task, as it did before small copies.
    const thumb = form.get("thumb")
    if (thumb instanceof File && thumb.size > 0 && thumb.size <= MAX_THUMB_BYTES) {
      const bytes = new Uint8Array(await thumb.arrayBuffer())
      if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
        // Never holds the tick up for long: past the wait the upload carries
        // on, and the owner's page falls back to the full photo meanwhile.
        await Promise.race([
          putCheckPhotoThumb(photo.key, Buffer.from(bytes)).catch(() => {}),
          new Promise<void>((resolve) => setTimeout(resolve, THUMB_WAIT_MS)),
        ])
      }
    }
  }

  const mark = await prisma.checkMark.create({
    data: {
      storeId: store.id,
      kind: active.kind,
      businessDate: dayToDb(active.day),
      itemId: item.id,
      itemText: item.en,
      sectionName: section.en,
      done,
      note,
      crewMemberId: crew.id,
      crewName: crew.name,
      // `at` is the database's clock at insert, after any photo upload, so
      // the latest row per task really is the last thing anyone did.
      photoKey: photo?.key ?? null,
      photoType: photo?.type ?? null,
      photoSize: photo?.size ?? null,
    },
    select: { id: true },
  })
  // "Done, but something is wrong" is something said to the owner, so it goes
  // into the check's conversation too, on its task. Practice says nothing.
  if (note && !active.practice) {
    try {
      const said = await saveCheckMessage({
        id: newMessageId(),
        store,
        kind: active.kind,
        day: active.day,
        from: { owner: false, crewMemberId: crew.id, name: crew.name },
        text: note,
        item: { id: item.id, en: item.en, es: item.es },
      })
      after(said.translate)
    } catch (err) {
      // The tick and its note are saved; only the copy in the conversation is not.
      logger.error("[checks.mark] note not added to the conversation", err)
    }
  }
  await bumpChecksGen()
  // "We're out of gloves" in a note goes on the dashboard. Never from practice, and after the response: crew never wait on it.
  if (note && !active.practice) {
    after(() => noteSupplyFromCrew({ store, crewName: crew.name, text: note, task: item.en, kind: active.kind, day: active.day, sourceId: `mark:${mark.id}` }))
  }

  // The form after this tick, with its version, so this phone's next refresh
  // finds nothing new. Setup already ran in the load above.
  return NextResponse.json({ ok: true, view: await loadCrewView(store, new Date(), { setup: false }) })
}

type StepArgs = {
  store: NonNullable<Awaited<ReturnType<typeof findStoreByCode>>>
  active: Awaited<ReturnType<typeof loadCrewView>>["open"][number]
  crew: NonNullable<Awaited<ReturnType<typeof crewFromPass>>>
  item: Awaited<ReturnType<typeof loadCrewView>>["open"][number]["sections"][number]["items"][number]
  section: Awaited<ReturnType<typeof loadCrewView>>["open"][number]["sections"][number]
  steps: string[]
  k: number
  done: boolean
  seen: FormDataEntryValue | null
  view: Awaited<ReturnType<typeof loadCrewView>>
}

/**
 * One tick or untick on a step inside a task. Steps follow the same rules as
 * tasks (`markDecision`): a tick on a step someone already ticked keeps
 * theirs, and an undo only undoes what the phone showed. When the tick is the
 * last step left, the task itself is ticked by the same person, unless it
 * needs a photo, which crew still take on the task.
 */
async function markStep({ store, active, crew, item, section, steps, k, done, seen, view }: StepArgs) {
  const businessDate = dayToDb(active.day)
  const where = { storeId: store.id, kind: active.kind, businessDate, store: { accountId: store.accountId } }
  const stepId = stepMarkId(item.id, k)
  const latest = await prisma.checkMark.findFirst({
    where: { ...where, itemId: stepId },
    orderBy: [{ at: "desc" }, { id: "desc" }],
    select: { id: true, done: true, note: true, crewName: true, photoKey: true },
  })
  const decision = markDecision(latest, { done, note: null, photo: false, seen: typeof seen === "string" && seen ? seen : null })
  if (decision === "keep") return NextResponse.json({ ok: true, view })
  if (decision === "stale") {
    return NextResponse.json(
      { error: `${latest?.crewName ?? "Someone"} just updated this step. Here is the latest list.`, view },
      { status: 409 },
    )
  }
  const row = {
    storeId: store.id,
    kind: active.kind,
    businessDate,
    sectionName: section.en,
    note: null,
    crewMemberId: crew.id,
    crewName: crew.name,
  }
  await prisma.checkMark.create({ data: { ...row, itemId: stepId, itemText: steps[k], done } })

  if (done && !item.photoRequired) {
    const ids = [item.id, ...steps.map((_, j) => stepMarkId(item.id, j))]
    const rows = await prisma.checkMark.findMany({
      where: { ...where, itemId: { in: ids } },
      orderBy: [{ at: "asc" }, { id: "asc" }],
      select: { itemId: true, done: true },
    })
    const state = new Map(rows.map((r) => [r.itemId, r.done]))
    const allSteps = steps.every((_, j) => state.get(stepMarkId(item.id, j)))
    if (allSteps && !state.get(item.id)) {
      await prisma.checkMark.create({ data: { ...row, itemId: item.id, itemText: item.en, done: true } })
    }
  }
  await bumpChecksGen()
  return NextResponse.json({ ok: true, view: await loadCrewView(store, new Date(), { setup: false }) })
}
