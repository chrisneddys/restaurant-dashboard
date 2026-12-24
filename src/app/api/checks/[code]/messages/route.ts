import { after, NextRequest, NextResponse } from "next/server"
import { findStoreByCode, type CrewStore } from "@/lib/checks/crew"
import { crewFromPass } from "@/lib/checks/marks"
import { takeMessagePhoto } from "@/lib/checks/message-photo"
import { CREW_PASS_HEADER, isMessageId, MAX_MESSAGE_CHARS } from "@/lib/checks/message-types"
import { crewReader, loadCrewChat, markChatRead, saveCheckMessage } from "@/lib/checks/messages"
import { loadSections } from "@/lib/checks/sections"
import { noteSupplyFromCrew } from "@/lib/checks/supply-note"
import { CHECK_KINDS, type CheckKindName } from "@/lib/checks/time"
import { rateLimit } from "@/lib/rate-limit"

/**
 * The crew's side of a check's conversation. The pass a PIN buys names the
 * store, the person and the check, and is the only way in: the poster link
 * alone reads and writes nothing here. It is sent in a header, not the URL.
 *
 * GET reads the conversation, POST sends into it, PUT says how far it was read.
 */
export const maxDuration = 30
const LIMIT = { limit: 90, windowMs: 60_000, identifyBy: "ip" as const }
const NO_STORE = { "Cache-Control": "no-store" }
type Ctx = { params: Promise<{ code: string }> }
type Crew = { id: string; name: string; kind: CheckKindName; day: string }

async function enter(request: NextRequest, { params }: Ctx): Promise<{ store: CrewStore; crew: Crew } | { refused: NextResponse }> {
  const limited = await rateLimit(request, LIMIT)
  if (limited) return { refused: limited }
  const store = await findStoreByCode((await params).code)
  if (!store) return { refused: NextResponse.json({ error: "This link is no longer in use." }, { status: 404 }) }
  const crew = await crewFromPass(store, request.headers.get(CREW_PASS_HEADER) ?? "")
  const kind = CHECK_KINDS.find((k) => k === crew?.kind)
  if (!crew || !kind) return { refused: NextResponse.json({ error: "Your PIN has timed out. Enter it again." }, { status: 401 }) }
  return { store, crew: { id: crew.id, name: crew.name, kind, day: crew.day } }
}

export async function GET(request: NextRequest, ctx: Ctx) {
  const r = await enter(request, ctx)
  if ("refused" in r) return r.refused
  return NextResponse.json({ chat: await loadCrewChat(r.store, r.crew.kind, r.crew.id, new Date()) }, { headers: NO_STORE })
}

export async function POST(request: NextRequest, ctx: Ctx) {
  const r = await enter(request, ctx)
  if ("refused" in r) return r.refused
  const { store, crew } = r
  const form = await request.formData().catch(() => null)
  if (!form) return NextResponse.json({ error: "That didn't come through. Try again." }, { status: 400 })
  const id = String(form.get("id") ?? "")
  const text = String(form.get("text") ?? "").trim().slice(0, MAX_MESSAGE_CHARS)
  const hasPhoto = form.get("photo") instanceof File
  if (!isMessageId(id) || (!text && !hasPhoto)) return NextResponse.json({ error: "Write something first." }, { status: 400 })

  const itemId = String(form.get("itemId") ?? "")
  const item = itemId
    ? (await loadSections(store.id, crew.kind, crew.day)).flatMap((s) => s.items).find((i) => i.id === itemId)
    : undefined
  const photo = await takeMessagePhoto(store.id, form)
  if (!photo.ok) return NextResponse.json({ error: photo.error }, { status: photo.status })

  const saved = await saveCheckMessage({
    id,
    store,
    kind: crew.kind,
    day: crew.day,
    from: { owner: false, crewMemberId: crew.id, name: crew.name },
    text,
    // A task taken off the list since: the words still go through, without it.
    item: item ? { id: item.id, en: item.en, es: item.es } : null,
    photo: photo.photo,
  })
  after(saved.translate)
  // "We're out of gloves" goes on the dashboard, after the reply: crew never
  // wait on it. A note on a tick is read by the tick's own route.
  if (text) {
    after(() => noteSupplyFromCrew({ store, crewName: crew.name, text, task: item?.en ?? null, kind: crew.kind, day: crew.day, sourceId: `message:${id}` }))
  }
  return NextResponse.json({ message: saved.message })
}

export async function PUT(request: NextRequest, ctx: Ctx) {
  const r = await enter(request, ctx)
  if ("refused" in r) return r.refused
  const body = (await request.json().catch(() => null)) as { seenTo?: unknown } | null
  const seenTo = Number(body?.seenTo)
  if (!Number.isFinite(seenTo) || seenTo <= 0) return NextResponse.json({ error: "Bad request" }, { status: 400 })
  await markChatRead({
    store: r.store,
    kind: r.crew.kind,
    reader: crewReader(r.crew.id),
    name: r.crew.name,
    seenTo: new Date(Math.min(seenTo, Date.now())),
  })
  return NextResponse.json({ ok: true })
}
