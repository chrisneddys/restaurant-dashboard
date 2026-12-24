import { createHash } from "node:crypto"
import { after, NextRequest, NextResponse } from "next/server"
import { getServerSession } from "next-auth"
import { authOptions, hasOwnerAccess } from "@/lib/auth"
import { getAccountStores } from "@/lib/account-stores"
import { takeMessagePhoto } from "@/lib/checks/message-photo"
import { isMessageId, MAX_EXTRA_TASK_CHARS, MAX_MESSAGE_CHARS } from "@/lib/checks/message-types"
import { chatChanged, loadOwnerChats, markChatRead, nextCheckDay, ownerReader, saveCheckMessage } from "@/lib/checks/messages"
import { loadSections } from "@/lib/checks/sections"
import { shortName } from "@/lib/checks/data"
import { CHECK_KINDS } from "@/lib/checks/time"
import { prisma } from "@/lib/prisma"
import { rateLimit, RATE_LIMIT_TIERS } from "@/lib/rate-limit"

/**
 * The owner's side of the store check conversations. Owners only, and only
 * stores on their account.
 *
 * GET every conversation. POST one message, comment or extra task, to one
 * store or (`everyStore`) to the same check at all of them. PUT how far a
 * conversation was read. DELETE takes back a message the caller sent.
 */
export const maxDuration = 30
const NO_STORE = { "Cache-Control": "no-store" }
const no = (error: string, status: number) => NextResponse.json({ error }, { status, headers: NO_STORE })

/** The id of one store's copy, the same on every retry, so sending again never doubles it. */
const copyId = (id: string, storeId: string) => `m${createHash("sha256").update(`${id}:${storeId}`).digest("hex").slice(0, 24)}`

type User = { id: string; accountId: string; name?: string | null }

async function owner(request: NextRequest): Promise<{ user: User } | { refused: NextResponse }> {
  const limited = await rateLimit(request, RATE_LIMIT_TIERS.moderate)
  if (limited) return { refused: limited }
  const session = await getServerSession(authOptions)
  if (!session?.user) return { refused: no("Unauthorized", 401) }
  if (!hasOwnerAccess(session.user.role)) return { refused: no("Forbidden", 403) }
  return { user: session.user }
}

/** Crew see who wrote it: "Vardan V.". */
function ownerName(user: User): string {
  const [first, ...rest] = (user.name ?? "").trim().split(/\s+/)
  return first ? shortName(first, rest.at(-1) ?? null) : "Owner"
}

export async function GET(request: NextRequest) {
  const r = await owner(request)
  if ("refused" in r) return r.refused
  const stores = await getAccountStores(r.user.accountId)
  const chats = await loadOwnerChats({ accountId: r.user.accountId, userId: r.user.id, storeIds: stores.map((s) => s.id), now: new Date() })
  return NextResponse.json({ chats }, { headers: NO_STORE })
}

export async function POST(request: NextRequest) {
  const r = await owner(request)
  if ("refused" in r) return r.refused
  const { user } = r
  const form = await request.formData().catch(() => null)
  if (!form) return no("That didn't come through. Try again.", 400)
  const kind = CHECK_KINDS.find((k) => k === form.get("kind"))
  const id = String(form.get("id") ?? "")
  const extra = form.get("extra") === "1"
  const text = String(form.get("text") ?? "").trim()
  const hasPhoto = form.get("photo") instanceof File
  if (!kind || !isMessageId(id)) return no("Bad request", 400)
  if (!text && (extra || !hasPhoto)) return no(extra ? "Say what needs doing." : "Write something first.", 400)
  const max = extra ? MAX_EXTRA_TASK_CHARS : MAX_MESSAGE_CHARS
  if (text.length > max) return no(`Keep it under ${max} characters.`, 400)

  const stores = await getAccountStores(user.accountId)
  const store = stores.find((s) => s.id === form.get("storeId"))
  if (!store) return no("Store not found", 404)
  const itemId = String(form.get("itemId") ?? "")
  // A task belongs to one store's list, so a comment on one goes to that store only.
  const everyStore = form.get("everyStore") === "1" && !itemId

  const now = new Date()
  const photo = await takeMessagePhoto(store.id, form)
  if (!photo.ok) return no(photo.error, photo.status)

  const send = async (to: { id: string }, messageId: string) => {
    const ref = { id: to.id, accountId: user.accountId }
    const day = await nextCheckDay(ref, kind, now)
    const item = itemId ? (await loadSections(ref.id, kind, day)).flatMap((s) => s.items).find((i) => i.id === itemId) : undefined
    if (itemId && !item) return null
    return saveCheckMessage({
      id: messageId,
      store: ref,
      kind,
      day,
      from: { owner: true, userId: user.id, name: ownerName(user) },
      text,
      item: item ? { id: item.id, en: item.en, es: item.es } : null,
      extra,
      photoRequired: form.get("photoRequired") === "1",
      photo: photo.photo,
    })
  }
  const first = await send(store, id)
  if (!first) return no("That task is no longer on the list.", 409)
  after(first.translate)
  if (everyStore) {
    // A store not open yet has nobody to read it.
    const others = stores.filter((s) => s.id !== store.id && s.lifecycleStage !== "pre_open")
    const sent = await Promise.all(others.map((s) => send(s, copyId(id, s.id))))
    for (const m of sent) if (m) after(m.translate)
  }
  return NextResponse.json({ message: first.message }, { headers: NO_STORE })
}

export async function PUT(request: NextRequest) {
  const r = await owner(request)
  if ("refused" in r) return r.refused
  const body = (await request.json().catch(() => null)) as { storeId?: unknown; kind?: unknown; seenTo?: unknown } | null
  const kind = CHECK_KINDS.find((k) => k === body?.kind)
  const seenTo = Number(body?.seenTo)
  if (!kind || !Number.isFinite(seenTo) || seenTo <= 0) return no("Bad request", 400)
  const store = (await getAccountStores(r.user.accountId)).find((s) => s.id === body?.storeId)
  if (!store) return no("Store not found", 404)
  await markChatRead({
    store: { id: store.id, accountId: r.user.accountId },
    kind,
    reader: ownerReader(r.user.id),
    name: ownerName(r.user),
    seenTo: new Date(Math.min(seenTo, Date.now())),
  })
  return NextResponse.json({ ok: true }, { headers: NO_STORE })
}

export async function DELETE(request: NextRequest) {
  const r = await owner(request)
  if ("refused" in r) return r.refused
  const id = request.nextUrl.searchParams.get("id") ?? ""
  // A tick on an extra task is on the day's record, so the task stays with it.
  const ticked = await prisma.checkMark.findFirst({
    where: { itemId: id, store: { accountId: r.user.accountId } },
    orderBy: [{ at: "desc" }, { id: "desc" }],
    select: { done: true, crewName: true },
  })
  if (ticked?.done) return no(`${ticked.crewName} already did this one, so it stays.`, 409)
  const { count } = await prisma.checkMessage.updateMany({
    where: {
      id,
      fromOwner: true,
      userId: r.user.id,
      deletedAt: null,
      store: { accountId: r.user.accountId },
    },
    data: { deletedAt: new Date() },
  })
  if (count === 0) return no("That message is no longer there.", 404)
  await chatChanged(r.user.accountId)
  return NextResponse.json({ ok: true }, { headers: NO_STORE })
}
