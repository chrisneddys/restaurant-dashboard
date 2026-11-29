/** Draws a frame at most 1600px on its long edge and encodes it as JPEG. */
export async function toJpeg(src: CanvasImageSource, w: number, h: number): Promise<Blob | null> {
  const scale = Math.min(1, 1600 / Math.max(w, h))
  const canvas = document.createElement("canvas")
  canvas.width = Math.round(w * scale)
  canvas.height = Math.round(h * scale)
  canvas.getContext("2d")!.drawImage(src, 0, 0, canvas.width, canvas.height)
  return new Promise<Blob | null>((r) => canvas.toBlob(r, "image/jpeg", 0.72))
}
