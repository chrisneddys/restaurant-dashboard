/**
 * Where a write-up's photo lives and how its key is checked. Pure, shared by
 * storage, the photo route and the save action. Kept apart from check photos,
 * so the nightly check-photo cleanup never touches one.
 */
const SAFE = /[^A-Za-z0-9_-]/g

export const writeUpPhotoPrefix = (accountId: string): string => `write-ups/${accountId.replace(SAFE, "_")}/`

const KEY_TAIL = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp)$/

/** A key this account uploaded: the right folder and the shape the upload gives it. */
export function isWriteUpPhotoKey(accountId: string, key: string): boolean {
  const prefix = writeUpPhotoPrefix(accountId)
  return key.startsWith(prefix) && KEY_TAIL.test(key.slice(prefix.length))
}

export const writeUpPhotoUrl = (key: string): string => `/api/write-ups/photo?key=${encodeURIComponent(key)}`
