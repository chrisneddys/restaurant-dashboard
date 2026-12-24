import { NextResponse } from "next/server"
import { isProductPhotoContentType, putCheckPhoto, putCheckPhotoThumb } from "@/lib/blob"
import { logger } from "@/lib/logger"
import { prisma } from "@/lib/prisma"
import { looksLikeImage, MAX_PHOTO_BYTES, MAX_THUMB_BYTES, PHOTO_CACHE_CONTROL } from "./photo"
import { photoSizeFrom, readCheckPhoto } from "./photo-serve"

type Saved = { ok: true; photo: { key: string; type: string } | null } | { ok: false; error: string; status: number }

/** The photo on a message being sent, checked and stored. `photo` null when there is none. */
export async function takeMessagePhoto(storeId: string, form: FormData): Promise<Saved> {
  const file = form.get("photo")
  if (!(file instanceof File) || file.size === 0) return { ok: true, photo: null }
  if (file.size > MAX_PHOTO_BYTES) return { ok: false, error: "That photo is too large.", status: 400 }
  if (!isProductPhotoContentType(file.type) || !looksLikeImage(new Uint8Array(await file.slice(0, 12).arrayBuffer()))) {
    return { ok: false, error: "That file isn't a photo the dashboard can store.", status: 400 }
  }
  let key: string
  try {
    key = (await putCheckPhoto(storeId, Buffer.from(await file.arrayBuffer()), file.type)).pathname
  } catch (err) {
    logger.error("[checks.messages] photo upload failed", err)
    return { ok: false, error: "The photo didn't upload. Try again.", status: 502 }
  }
  const thumb = form.get("thumb")
  if (thumb instanceof File && thumb.size > 0 && thumb.size <= MAX_THUMB_BYTES) {
    const bytes = new Uint8Array(await thumb.arrayBuffer())
    // The small copy is optional: without it the full photo is shown.
    if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) await putCheckPhotoThumb(key, Buffer.from(bytes)).catch(() => {})
  }
  return { ok: true, photo: { key, type: file.type } }
}

/** One message's photo. `where` must already hold the reader to what they may see. */
export async function serveMessagePhoto(
  url: string,
  where: { id: string; storeId?: string; kind?: "MORNING" | "EVENING"; store: { accountId: string } },
): Promise<Response> {
  const row = await prisma.checkMessage.findFirst({
    where: { ...where, photoKey: { not: null }, deletedAt: null },
    select: { photoKey: true, photoType: true, photoPurgedAt: true },
  })
  if (!row) return NextResponse.json({ error: "Photo not found" }, { status: 404 })
  if (row.photoPurgedAt) return NextResponse.json({ error: "Photo removed to save space" }, { status: 410 })
  let photo
  try {
    photo = await readCheckPhoto(row.photoKey!, photoSizeFrom(url))
  } catch (err) {
    logger.error("[checks.messages] photo read failed", err)
    return NextResponse.json({ error: "Photo storage is temporarily unavailable" }, { status: 503 })
  }
  if (!photo.found) return NextResponse.json({ error: "Photo not found in storage" }, { status: 404 })
  return new Response(photo.stream, {
    headers: {
      "Content-Type": photo.contentType ?? row.photoType ?? "image/jpeg",
      "Cache-Control": PHOTO_CACHE_CONTROL,
      "X-Content-Type-Options": "nosniff",
    },
  })
}
