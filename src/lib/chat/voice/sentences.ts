/**
 * Streamed answer text in, speakable sentences out — in order, each as soon
 * as it is complete, so the first sentence is on its way to the voice while
 * the engine is still writing the second.
 *
 * Pure and client-safe. The answer is markdown written for a screen; what a
 * voice should say is the words, so list markers, emphasis, code ticks,
 * links and headings are stripped, and tables and code blocks are skipped
 * outright (a table read aloud is noise; the screen shows it).
 */

/** Words that end in a period without ending a sentence. */
const ABBREVIATIONS = new Set([
  "mr", "mrs", "ms", "dr", "st", "ave", "blvd", "rd", "vs", "etc", "approx",
  "inc", "co", "corp", "ltd", "jan", "feb", "mar", "apr", "jun", "jul", "aug",
  "sep", "sept", "oct", "nov", "dec", "mon", "tue", "wed", "thu", "fri", "sat",
  "sun", "no", "est", "e.g", "i.e", "a.m", "p.m", "wk", "yr", "qty",
])

/** A run with no sentence end is split at a pause once it is this long. */
const MAX_RUN = 240
const MIN_SPLIT = 80

/** Sentence end: terminal punctuation, optional closers, then whitespace. */
const SENTENCE_END = /[.!?…]+["'”’)\]]*(?=\s)/g

export class SentenceSplitter {
  private pending = ""
  private atLineStart = true
  private inFence = false

  /** Feed the next streamed delta; returns the sentences it completed. */
  push(delta: string): string[] {
    this.pending += delta
    const out: string[] = []
    for (;;) {
      const cut = this.nextCut()
      if (cut === null) break
      const piece = this.pending.slice(0, cut.end)
      this.pending = this.pending.slice(cut.end)
      this.emit(piece, cut.lineEnd, out)
    }
    return out
  }

  /** The answer finished: whatever is left is the last sentence. */
  flush(): string[] {
    const out: string[] = []
    const rest = this.pending
    this.pending = ""
    if (rest.trim()) this.emit(rest, true, out)
    this.atLineStart = true
    this.inFence = false
    return out
  }

  reset(): void {
    this.pending = ""
    this.atLineStart = true
    this.inFence = false
  }

  private lineIsUnspoken(): boolean {
    if (this.inFence) return true
    if (!this.atLineStart) return false
    const head = this.pending.trimStart()
    return head.startsWith("|") || head.startsWith("```")
  }

  private nextCut(): { end: number; lineEnd: boolean } | null {
    const nl = this.pending.indexOf("\n")
    // Tables and code: nothing is spoken, so only a line end matters.
    if (this.lineIsUnspoken()) return nl >= 0 ? { end: nl + 1, lineEnd: true } : null

    SENTENCE_END.lastIndex = 0
    let m: RegExpExecArray | null
    while ((m = SENTENCE_END.exec(this.pending)) !== null) {
      const end = m.index + m[0].length
      if (nl >= 0 && nl < end) break
      if (this.isFalseEnd(m.index, m[0])) continue
      return { end, lineEnd: false }
    }
    if (nl >= 0) return { end: nl + 1, lineEnd: true }

    if (this.pending.length > MAX_RUN) {
      const window = this.pending.slice(0, MAX_RUN)
      const pause = Math.max(
        window.lastIndexOf(", "),
        window.lastIndexOf("; "),
        window.lastIndexOf(" — "),
        window.lastIndexOf(": "),
      )
      const at = pause >= MIN_SPLIT ? pause + 1 : window.lastIndexOf(" ")
      if (at > 0) return { end: at + 1, lineEnd: false }
    }
    return null
  }

  /** "Dr. Smith", "St. Louis", "e.g. this", or a "1." list marker. */
  private isFalseEnd(index: number, punct: string): boolean {
    if (!punct.startsWith(".")) return false
    const before = this.pending.slice(0, index)
    const word = /([A-Za-z.]+|\d+)$/.exec(before)?.[1] ?? ""
    if (/^\d+$/.test(word)) {
      // "1. Hollywood" at the start of a line is a list marker, not a sentence.
      return this.atLineStart && before.trim() === word && word.length <= 2
    }
    if (word.length === 1 && /[A-Z]/.test(word)) return true // an initial
    return ABBREVIATIONS.has(word.toLowerCase())
  }

  private emit(piece: string, lineEnd: boolean, out: string[]): void {
    const startedLine = this.atLineStart
    this.atLineStart = lineEnd
    const trimmed = piece.trim()
    if (startedLine && trimmed.startsWith("```")) {
      this.inFence = !this.inFence
      return
    }
    if (this.inFence) return
    if (startedLine && trimmed.startsWith("|")) return
    const spoken = speakable(piece, startedLine)
    if (spoken) out.push(spoken)
  }
}

/** One piece of markdown as words a voice can say, or null for nothing. */
export function speakable(text: string, atLineStart = true): string | null {
  let s = text
  if (atLineStart) {
    s = s
      .replace(/^\s*#{1,6}\s+/, "") // heading
      .replace(/^\s*>\s?/, "") // quote
      .replace(/^\s*(?:[-*+•]|\d{1,2}[.)])\s+/, "") // list marker
  }
  s = s
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "") // images
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1") // links -> their text
    .replace(/https?:\/\/\S+/g, "") // bare urls
    .replace(/#(\d)/g, "number $1") // "#1 seller"
    .replace(/`([^`]*)`/g, "$1") // inline code
    .replace(/(\*\*|__)(.+?)\1/g, "$2") // bold
    .replace(/(^|[^\w*])[*_]([^*_\n]+)[*_](?=[^\w*]|$)/g, "$1$2") // italic
    .replace(/[*_`#]+/g, " ")
    .replace(/\s*(?:->|→)\s*/g, " to ")
    .replace(/\s+/g, " ")
    .trim()
  return /[\p{L}\p{N}]/u.test(s) ? s : null
}
