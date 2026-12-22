import { randomUUID } from "node:crypto"
import { Readable } from "node:stream"
import {
  DeleteObjectCommand,
  GetObjectCommand,
  NoSuchKey,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3"
import { helpPhotoPrefix } from "@/lib/checks/help"
import { writeUpPhotoPrefix } from "@/lib/counter/write-up-photo"
import { countS3 } from "@/lib/usage/s3-count"

export type InvoicePdfUpload = {
  pathname: string
  url: string
  size: number
  uploadedAt: Date
}

type InvoicePdfFetch = {
  statusCode: number
  stream: ReadableStream<Uint8Array>
}

let client: S3Client | null = null

/** TCP/TLS connect to R2. */
export const R2_CONNECTION_TIMEOUT_MS = 5_000
/** One R2 request (invoice PDFs are a few MB at most). */
export const R2_REQUEST_TIMEOUT_MS = 30_000

function getR2Client(): { client: S3Client; bucket: string; endpoint: string } {
  const bucket = process.env.R2_BUCKET_NAME
  if (!bucket) throw new Error("R2_BUCKET_NAME is not set")

  const accountId = process.env.R2_ACCOUNT_ID
  const endpoint =
    process.env.R2_ENDPOINT ??
    (accountId ? `https://${accountId}.r2.cloudflarestorage.com` : undefined)
  if (!endpoint) throw new Error("R2_ENDPOINT or R2_ACCOUNT_ID is required")

  const accessKeyId = process.env.R2_ACCESS_KEY_ID
  const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY
  if (!accessKeyId || !secretAccessKey) {
    throw new Error("R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY are required")
  }

  if (!client) {
    client = new S3Client({
      region: process.env.R2_REGION ?? "auto",
      endpoint,
      credentials: { accessKeyId, secretAccessKey },
      // The SDK's default is no timeout at all: a stalled R2 connection held
      // the invoice sync (and an owner opening a PDF) until the function was
      // killed. Fail the request instead; the SDK's own retries still apply.
      requestHandler: {
        connectionTimeout: R2_CONNECTION_TIMEOUT_MS,
        requestTimeout: R2_REQUEST_TIMEOUT_MS,
        throwOnRequestTimeout: true,
      },
    })
    countS3(client)
  }

  return { client, bucket, endpoint }
}

function toEmptyStream(): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.close()
    },
  })
}

function toWebStream(body: unknown): ReadableStream<Uint8Array> {
  if (body instanceof ReadableStream) return body
  if (body instanceof Readable) {
    return Readable.toWeb(body) as ReadableStream<Uint8Array>
  }
  const webBody = body as { transformToWebStream?: unknown }
  if (body && typeof webBody.transformToWebStream === "function") {
    return (webBody as { transformToWebStream: () => ReadableStream<Uint8Array> })
      .transformToWebStream()
  }
  throw new Error("R2 response body is not a readable stream")
}

function buildPrivateObjectUrl(endpoint: string, bucket: string, key: string): string {
  return `${endpoint.replace(/\/$/, "")}/${bucket}/${key}`
}

export async function putInvoicePdf(
  emailMessageId: string,
  pdfBytes: Buffer,
): Promise<InvoicePdfUpload> {
  const { client, bucket, endpoint } = getR2Client()
  const safeId = emailMessageId.replace(/[^A-Za-z0-9._-]/g, "_")
  const key = `invoices/${safeId}-${randomUUID()}.pdf`

  await client.send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: key,
      Body: pdfBytes,
      ContentType: "application/pdf",
    }),
  )

  return {
    pathname: key,
    url: buildPrivateObjectUrl(endpoint, bucket, key),
    size: pdfBytes.byteLength,
    uploadedAt: new Date(),
  }
}

export async function getInvoicePdfStream(pathname: string): Promise<InvoicePdfFetch> {
  const { client, bucket } = getR2Client()

  try {
    const result = await client.send(
      new GetObjectCommand({
        Bucket: bucket,
        Key: pathname,
      }),
    )

    return {
      statusCode: result.$metadata.httpStatusCode ?? 200,
      stream: toWebStream(result.Body),
    }
  } catch (err) {
    if (err instanceof NoSuchKey || (err as { name?: string }).name === "NoSuchKey") {
      return { statusCode: 404, stream: toEmptyStream() }
    }
    throw err
  }
}

// --- Product photos (one per CanonicalIngredient) ----------------------------

const PRODUCT_PHOTO_CONTENT_TYPES = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
} as const

type ProductPhotoContentType = keyof typeof PRODUCT_PHOTO_CONTENT_TYPES

type ProductPhotoUpload = {
  pathname: string
  size: number
  uploadedAt: Date
}

type ProductPhotoFetch = {
  statusCode: number
  stream: ReadableStream<Uint8Array>
  contentType: string | null
}

export function isProductPhotoContentType(value: string): value is ProductPhotoContentType {
  return Object.hasOwn(PRODUCT_PHOTO_CONTENT_TYPES, value)
}

export async function putProductPhoto(
  canonicalIngredientId: string,
  photoBytes: Buffer,
  contentType: ProductPhotoContentType,
): Promise<ProductPhotoUpload> {
  const { client, bucket } = getR2Client()
  const safeId = canonicalIngredientId.replace(/[^A-Za-z0-9._-]/g, "_")
  const ext = PRODUCT_PHOTO_CONTENT_TYPES[contentType]
  const key = `products/${safeId}-${randomUUID()}.${ext}`

  await client.send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: key,
      Body: photoBytes,
      ContentType: contentType,
    }),
  )

  return {
    pathname: key,
    size: photoBytes.byteLength,
    uploadedAt: new Date(),
  }
}

export async function getProductPhotoStream(pathname: string): Promise<ProductPhotoFetch> {
  const { client, bucket } = getR2Client()

  try {
    const result = await client.send(
      new GetObjectCommand({
        Bucket: bucket,
        Key: pathname,
      }),
    )

    return {
      statusCode: result.$metadata.httpStatusCode ?? 200,
      stream: toWebStream(result.Body),
      contentType: result.ContentType ?? null,
    }
  } catch (err) {
    if (err instanceof NoSuchKey || (err as { name?: string }).name === "NoSuchKey") {
      return { statusCode: 404, stream: toEmptyStream(), contentType: null }
    }
    throw err
  }
}

/**
 * Best-effort delete. Swallows NoSuchKey so callers can safely replace photos
 * without checking existence first; any other error propagates.
 */
export async function deleteProductPhoto(pathname: string): Promise<void> {
  const { client, bucket } = getR2Client()
  try {
    await client.send(
      new DeleteObjectCommand({
        Bucket: bucket,
        Key: pathname,
      }),
    )
  } catch (err) {
    if (err instanceof NoSuchKey || (err as { name?: string }).name === "NoSuchKey") return
    throw err
  }
}

// --- Store check photos (one per checklist section) --------------------------

/**
 * Where a check photo lives when R2 is not configured: a folder on local disk.
 * Development and tests only — production without R2 refuses the upload
 * rather than writing to a serverless function's throwaway filesystem.
 */
function localCheckPhotoDir(): string | null {
  if (process.env.R2_BUCKET_NAME) return null
  if (process.env.NODE_ENV === "production" && !process.env.CHECK_PHOTOS_LOCAL_DIR) return null
  return process.env.CHECK_PHOTOS_LOCAL_DIR ?? `${process.cwd()}/.check-photos`
}

async function putCheckObject(key: string, bytes: Buffer, contentType: string): Promise<void> {
  const localDir = localCheckPhotoDir()
  if (localDir) {
    const { mkdir, writeFile } = await import("node:fs/promises")
    const path = `${localDir}/${key}`
    await mkdir(path.slice(0, path.lastIndexOf("/")), { recursive: true })
    await writeFile(path, bytes)
    return
  }
  const { client, bucket } = getR2Client()
  await client.send(
    new PutObjectCommand({ Bucket: bucket, Key: key, Body: bytes, ContentType: contentType }),
  )
}

export async function putCheckPhoto(
  storeId: string,
  photoBytes: Buffer,
  contentType: ProductPhotoContentType,
): Promise<ProductPhotoUpload> {
  const safeId = storeId.replace(/[^A-Za-z0-9._-]/g, "_")
  const key = `checks/${safeId}/${randomUUID()}.${PRODUCT_PHOTO_CONTENT_TYPES[contentType]}`
  await putCheckObject(key, photoBytes, contentType)
  return { pathname: key, size: photoBytes.byteLength, uploadedAt: new Date() }
}

/**
 * One of the owner's how-to reference photos for a check task:
 * `check-help/<account>/<uuid>.<ext>`, stored like a check photo.
 */
export async function putCheckHelpPhoto(
  accountId: string,
  photoBytes: Buffer,
  contentType: ProductPhotoContentType,
): Promise<ProductPhotoUpload> {
  const key = `${helpPhotoPrefix(accountId)}${randomUUID()}.${PRODUCT_PHOTO_CONTENT_TYPES[contentType]}`
  await putCheckObject(key, photoBytes, contentType)
  return { pathname: key, size: photoBytes.byteLength, uploadedAt: new Date() }
}

/** A photo on an employee write-up: `write-ups/<account>/<uuid>.<ext>`. */
export async function putWriteUpPhoto(
  accountId: string,
  photoBytes: Buffer,
  contentType: ProductPhotoContentType,
): Promise<ProductPhotoUpload> {
  const key = `${writeUpPhotoPrefix(accountId)}${randomUUID()}.${PRODUCT_PHOTO_CONTENT_TYPES[contentType]}`
  await putCheckObject(key, photoBytes, contentType)
  return { pathname: key, size: photoBytes.byteLength, uploadedAt: new Date() }
}

/**
 * Where the small copy of a check photo lives: beside the full one, so any
 * row that knows the photo's key can find its thumbnail with no new column.
 * Photos taken before thumbnails existed have none; readers fall back.
 */
export function checkThumbKey(photoKey: string): string {
  return `${photoKey.replace(/\.[A-Za-z0-9]+$/, "")}.thumb.jpg`
}

/** Save the phone-made small JPEG of a check photo next to the full one. */
export async function putCheckPhotoThumb(photoKey: string, jpegBytes: Buffer): Promise<void> {
  await putCheckObject(checkThumbKey(photoKey), jpegBytes, "image/jpeg")
}

/** Best-effort removal, for photos of a submission that did not go through. */
export async function deleteCheckPhoto(pathname: string): Promise<void> {
  const localDir = localCheckPhotoDir()
  if (localDir) {
    const { rm } = await import("node:fs/promises")
    await rm(`${localDir}/${pathname}`, { force: true })
    return
  }
  await deleteProductPhoto(pathname)
}

/**
 * Delete many check photos (and small copies), a few at a time, with the
 * same single-object delete the rest of the app already uses on R2. Returns
 * the keys storage confirmed gone; a key that was already missing counts as
 * gone, and a key that failed is left out. Only keys under `checks/` are ever
 * sent, so a bad row can't reach invoices, backups or screen media.
 */
export async function deleteCheckObjects(keys: string[]): Promise<Set<string>> {
  const safe = [...new Set(keys)].filter((k) => k.startsWith("checks/") && !k.includes(".."))
  const gone = new Set<string>()
  const queue = [...safe]
  const worker = async () => {
    for (let k = queue.shift(); k !== undefined; k = queue.shift()) {
      try {
        await deleteCheckPhoto(k)
        gone.add(k)
      } catch {
        // Left out of `gone`: the row keeps its photo and the next night retries.
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(8, safe.length) }, worker))
  return gone
}

export async function getCheckPhotoStream(pathname: string): Promise<ProductPhotoFetch> {
  const localDir = localCheckPhotoDir()
  if (localDir) {
    const { readFile } = await import("node:fs/promises")
    try {
      const bytes = await readFile(`${localDir}/${pathname}`)
      return {
        statusCode: 200,
        stream: new ReadableStream({
          start(c) {
            c.enqueue(new Uint8Array(bytes))
            c.close()
          },
        }),
        contentType: null,
      }
    } catch {
      return { statusCode: 404, stream: toEmptyStream(), contentType: null }
    }
  }
  return getProductPhotoStream(pathname)
}

// --- Screens images (TV menu boards) ------------------------------------------

/**
 * A screen image: `screens/<account>/<uuid>.<ext>`. Stored like a check photo,
 * so development without R2 writes to the same local folder.
 */
export async function putScreenMedia(
  accountId: string,
  bytes: Buffer,
  contentType: ProductPhotoContentType,
): Promise<ProductPhotoUpload> {
  const safeId = accountId.replace(/[^A-Za-z0-9._-]/g, "_")
  const key = `screens/${safeId}/${randomUUID()}.${PRODUCT_PHOTO_CONTENT_TYPES[contentType]}`
  await putCheckObject(key, bytes, contentType)
  return { pathname: key, size: bytes.byteLength, uploadedAt: new Date() }
}

export async function getScreenMediaStream(pathname: string): Promise<ProductPhotoFetch> {
  return getCheckPhotoStream(pathname)
}

export async function deleteScreenMedia(pathname: string): Promise<void> {
  return deleteCheckPhoto(pathname)
}

/** The small copy the dashboard shows, beside the full picture (no new column, like a check photo's). */
export async function putScreenThumb(pathname: string, jpegBytes: Buffer): Promise<void> {
  await putCheckObject(checkThumbKey(pathname), jpegBytes, "image/jpeg")
}

/**
 * The owner's original file, kept beside the TV copy whenever the TV copy was
 * redrawn: `screens/<account>/originals/<uuid>.<ext>`, same uuid. The extra
 * folder keeps it off /api/tv/media, whose key rule allows no subfolder.
 */
/** The lossless 1920 x 1080 copy, beside the TV copy like its thumbnail (no new column). */
export function screenFhdKey(blobKey: string): string {
  return `${blobKey.replace(/\.[A-Za-z0-9]+$/, "")}.fhd.png`
}

export async function putScreenFhd(blobKey: string, pngBytes: Buffer): Promise<void> {
  await putCheckObject(screenFhdKey(blobKey), pngBytes, "image/png")
}

export function screenOriginalKey(blobKey: string, contentType: ProductPhotoContentType): string {
  const m = /^(screens\/[^/]+)\/([^/]+)\.[A-Za-z0-9]+$/.exec(blobKey)
  if (!m) throw new Error("bad screen media key")
  return `${m[1]}/originals/${m[2]}.${PRODUCT_PHOTO_CONTENT_TYPES[contentType]}`
}

export async function putScreenOriginal(
  blobKey: string,
  bytes: Buffer,
  contentType: ProductPhotoContentType,
): Promise<string> {
  const key = screenOriginalKey(blobKey, contentType)
  await putCheckObject(key, bytes, contentType)
  return key
}

/** One part of a picture too big for one request. Joined and deleted by the upload that finishes it. */
export function screenPartKey(accountId: string, uploadId: string, part: number): string {
  return `screens-parts/${accountId.replace(/[^A-Za-z0-9._-]/g, "_")}/${uploadId}/${part}`
}

export async function putScreenPart(key: string, bytes: Buffer): Promise<void> {
  await putCheckObject(key, bytes, "application/octet-stream")
}

export async function readScreenPart(key: string): Promise<Buffer | null> {
  const res = await getCheckPhotoStream(key)
  if (res.statusCode !== 200) return null
  return Buffer.from(await new Response(res.stream).arrayBuffer())
}
