/**
 * The mic level, outside React state.
 *
 * It changes ~15 times a second. Putting it in the hook's state would
 * re-render the whole chat 15 times a second, so it lives here and only the
 * component that draws the waveform subscribes (`useVoiceLevel`), or a canvas
 * reads it imperatively (`subscribeVoiceLevel`). One voice session runs at a
 * time, so one store is enough.
 */
type Listener = (level: number) => void

let current = 0
const listeners = new Set<Listener>()

export function setVoiceLevel(level: number): void {
  const next = Math.round(level * 100) / 100
  if (next === current) return
  current = next
  for (const l of listeners) l(current)
}

export function getVoiceLevel(): number {
  return current
}

/** Imperative subscription; returns the unsubscribe. */
export function subscribeVoiceLevel(listener: Listener): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
