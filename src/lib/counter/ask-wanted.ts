/**
 * A press on the ask bar before its code has arrived. The panel loads after the
 * page does, and a press in between used to do nothing at all. No imports, so
 * the bar can write here without pulling the panel in.
 */
export interface AskWanted {
  question: string
  voice: boolean
}

const KEEP_MS = 10_000
let wanted: (AskWanted & { at: number }) | null = null

export function wantAsk(w: AskWanted, now = Date.now()): void {
  wanted = { ...w, at: now }
}

/** The waiting press, once. */
export function takeAskWanted(now = Date.now()): AskWanted | null {
  const w = wanted
  wanted = null
  return w && now - w.at < KEEP_MS ? { question: w.question, voice: w.voice } : null
}
