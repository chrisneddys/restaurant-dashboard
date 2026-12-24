import { toJpeg } from "./jpeg"

/** Shrinks a camera photo to at most 1600px on its long edge, as JPEG. */
export async function compress(file: File): Promise<Blob> {
  try {
    const bmp = await createImageBitmap(file)
    const blob = await toJpeg(bmp, bmp.width, bmp.height)
    if (blob) return blob
  } catch {}
  return file
}

/**
 * Photos come from a live camera view inside the page (`CameraSheet`), so
 * there is no way to pick a saved picture from the camera roll or a
 * computer's files. Only a browser with no camera API at all falls back to
 * the file input, which carries capture="environment" and opens the camera
 * on phones.
 */
export function hasLiveCamera(): boolean {
  return typeof navigator !== "undefined" && typeof navigator.mediaDevices?.getUserMedia === "function"
}

/**
 * The owner's small copy of a photo: 640 px on the long edge, 30 to 60 KB,
 * still sharp on a review card on a 3x phone screen, so a page of photos
 * does not download every full one. Null when the phone cannot make one;
 * the photo still goes up without it.
 */
export async function thumbnail(photo: Blob): Promise<Blob | null> {
  try {
    const bmp = await createImageBitmap(photo)
    const scale = Math.min(1, 640 / Math.max(bmp.width, bmp.height))
    const canvas = document.createElement("canvas")
    canvas.width = Math.max(1, Math.round(bmp.width * scale))
    canvas.height = Math.max(1, Math.round(bmp.height * scale))
    canvas.getContext("2d")!.drawImage(bmp, 0, 0, canvas.width, canvas.height)
    bmp.close()
    return await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/jpeg", 0.7))
  } catch {
    return null
  }
}
