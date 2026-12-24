/**
 * Opens what is folded above in a scrolling conversation without moving the
 * words on screen, then slides up a little so the older ones come into view.
 */
export function unfold(log: HTMLElement | null | undefined, open: () => void, still: boolean) {
  const fromEnd = log ? log.scrollHeight - log.scrollTop : 0
  open()
  if (!log) return
  log.scrollTop = log.scrollHeight - fromEnd
  log.scrollBy?.({ top: -log.clientHeight * 0.6, behavior: still ? "auto" : "smooth" })
}
