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

/* ── Did the voice say the numbers that were sent? ──────────────────────
 *
 * The voice model is told to read verbatim, but it is a model: it can round
 * "$2,140.50" to "about two thousand", or swap two digits. The engine checks
 * each read-aloud chunk against the model's own transcript of what it said
 * (`response.output_audio_transcript.done`) and stops reading on a mismatch.
 *
 * Only "every number written is somewhere in what was said" is checked —
 * extra spoken numbers ("twenty twenty-six" for 2026) are not a mismatch.
 * When the transcript spells numbers in a way this parser cannot follow, the
 * chunk counts as "unchecked", never as a mismatch.
 */
export type NumberCheck = "ok" | "mismatch" | "unchecked"

const DIGIT_NUMBER = /\$?\d{1,3}(?:,\d{3})+(?:\.\d+)?|\$?\d+(?:\.\d+)?/g

/**
 * Digits that are read as a name, a day or a time and not as an amount:
 * "#396436-00", "invoice 145623456", "2026-12-22", "12/22", "7:00 PM". They are
 * said in too many ways to check ("three nine six…", "seven"), and holding one
 * to its digits stopped the reading on an answer that was right.
 */
const NOT_AMOUNTS =
  /(?:#|\b(?:number|no\.|invoice|order|sku|code)\s+)[A-Z]{0,3}\d[\w-]*|\b\d+(?:-\d+)+\b|\b\d{1,2}\/\d{1,2}(?:\/\d{2,4})?\b|\b\d{1,2}:\d{2}\b/gi

/** Each number in written text, with the forms it may be spoken as. Years are skipped. */
export function writtenNumbers(written: string): number[][] {
  const text = written.replace(NOT_AMOUNTS, " ")
  const out: number[][] = []
  DIGIT_NUMBER.lastIndex = 0
  for (let m = DIGIT_NUMBER.exec(text); m; m = DIGIT_NUMBER.exec(text)) {
    const raw = m[0]
    const v = Number(raw.replace(/[$,]/g, ""))
    if (!Number.isFinite(v)) continue
    // A bare four-digit year ("2026") is said "twenty twenty-six": skip it.
    if (/^(19|20)\d\d$/.test(raw)) continue
    const after = text.slice(m.index + raw.length, m.index + raw.length + 2)
    const forms = [v]
    if (/^[kK]\b|^[kK]$/.test(after)) forms.push(v * 1_000)
    else if (/^M\b|^M$/.test(after)) forms.push(v * 1_000_000)
    else if (/^[bB]\b|^[bB]$/.test(after)) forms.push(v * 1_000_000_000)
    out.push(forms)
  }
  return out
}

const UNITS: Record<string, number> = {
  zero: 0, oh: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9,
}
const TEENS: Record<string, number> = {
  ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16,
  seventeen: 17, eighteen: 18, nineteen: 19,
}
const TENS: Record<string, number> = {
  twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90,
}
const ORDINAL_UNITS: Record<string, number> = {
  first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9,
}
const ORDINAL_TEENS: Record<string, number> = {
  tenth: 10, eleventh: 11, twelfth: 12, thirteenth: 13, fourteenth: 14, fifteenth: 15,
  sixteenth: 16, seventeenth: 17, eighteenth: 18, nineteenth: 19,
}
const ORDINAL_TENS: Record<string, number> = {
  twentieth: 20, thirtieth: 30, fortieth: 40, fiftieth: 50, sixtieth: 60, seventieth: 70, eightieth: 80, ninetieth: 90,
}
const SCALES: Record<string, number> = { thousand: 1_000, million: 1_000_000, billion: 1_000_000_000 }

type Item = { n: number } | { w: string }

/**
 * The numbers in a spoken transcript — digits ("$4,210", "27.4%") and English
 * number words ("two thousand one hundred forty dollars and fifty cents",
 * "twenty-seven point four percent"). `reliable` is false when a run of
 * number words did not parse, in which case nothing should be concluded.
 */
export function spokenNumbers(transcript: string): { values: number[]; reliable: boolean } {
  const tokens = transcript
    .toLowerCase()
    .replace(/(\d),(?=\d{3})/g, "$1")
    .replace(/-/g, " ")
    .replace(/[^a-z0-9.$%\s]/g, " ")
    .replace(/\.(?!\d)/g, " ")
    .split(/\s+/)
    .filter(Boolean)

  const items: Item[] = []
  let reliable = true
  let i = 0
  const isWordNum = (t: string) =>
    t in UNITS || t in TEENS || t in TENS || t === "hundred" || t in SCALES || t in ORDINAL_UNITS ||
    t in ORDINAL_TEENS || t in ORDINAL_TENS || t === "point"
  while (i < tokens.length) {
    const t = tokens[i]
    const digit = /^\$?(\d+(?:\.\d+)?)(%|k)?$/.exec(t)
    if (digit) {
      let v = Number(digit[1])
      if (digit[2] === "k") v *= 1_000
      const scale = SCALES[tokens[i + 1] ?? ""]
      if (scale) {
        v *= scale
        i++
      }
      items.push({ n: v })
      i++
      continue
    }
    if (t === "a" && (tokens[i + 1] === "hundred" || (tokens[i + 1] ?? "") in SCALES)) {
      tokens[i] = "one"
      continue
    }
    if (t !== "point" && t !== "oh" && isWordNum(t)) {
      const run = parseWordRun(tokens, i)
      if (!run.ok) reliable = false
      for (const n of run.values) items.push({ n })
      i = run.next
      continue
    }
    if (t === "point" && UNITS[tokens[i + 1] ?? ""] !== undefined) {
      // "point five" with no whole part.
      const run = parseWordRun(["zero", ...tokens.slice(i)], 0)
      if (!run.ok) reliable = false
      for (const n of run.values) items.push({ n })
      i += run.next - 1
      continue
    }
    items.push({ w: t })
    i++
  }

  // "X dollars (and) Y cents" is one amount.
  const values: number[] = []
  for (let k = 0; k < items.length; k++) {
    const a = items[k]
    if (!("n" in a)) continue
    const unit = items[k + 1]
    if (unit && "w" in unit && /^dollars?$/.test(unit.w)) {
      let j = k + 2
      const and = items[j]
      if (and && "w" in and && and.w === "and") j++
      const c = items[j]
      const cents = items[j + 1]
      if (c && "n" in c && cents && "w" in cents && /^cents?$/.test(cents.w) && c.n < 100) {
        values.push(a.n + c.n / 100)
        k = j + 1
        continue
      }
    }
    values.push(a.n)
  }
  return { values, reliable }
}

type Kind = "unit" | "teen" | "tens" | "hundred" | "scale" | null

function parseWordRun(tokens: string[], start: number): { values: number[]; next: number; ok: boolean } {
  const values: number[] = []
  let total = 0
  let current = 0
  let last: Kind = null
  let any = false
  let ok = true
  let i = start
  const emit = () => {
    if (any) values.push(total + current)
    total = 0
    current = 0
    last = null
    any = false
  }
  while (i < tokens.length) {
    const t = tokens[i]
    if (t === "and" && any && isNumberWord(tokens[i + 1] ?? "")) {
      i++
      continue
    }
    const unit = UNITS[t] ?? ORDINAL_UNITS[t]
    const teen = TEENS[t] ?? ORDINAL_TEENS[t]
    const tens = TENS[t] ?? ORDINAL_TENS[t]
    const ordinal = t in ORDINAL_UNITS || t in ORDINAL_TEENS || t in ORDINAL_TENS
    if (unit !== undefined && t !== "oh") {
      if (!(last === null || last === "tens" || last === "hundred" || last === "scale")) emit()
      current += unit
      last = "unit"
    } else if (teen !== undefined) {
      if (!(last === null || last === "hundred" || last === "scale")) emit()
      current += teen
      last = "teen"
    } else if (tens !== undefined) {
      if (!(last === null || last === "hundred" || last === "scale")) emit()
      current += tens
      last = "tens"
    } else if (t === "hundred") {
      if (last !== "unit" && last !== "teen" && last !== "tens") {
        ok = false
        break
      }
      current *= 100
      last = "hundred"
    } else if (t in SCALES) {
      if (current === 0) {
        ok = false
        break
      }
      total += current * SCALES[t]
      current = 0
      last = "scale"
    } else if (t === "point") {
      const digits: string[] = []
      let j = i + 1
      while (j < tokens.length && UNITS[tokens[j]] !== undefined) digits.push(String(UNITS[tokens[j++]]))
      if (digits.length === 0) {
        ok = false
        break
      }
      let v = total + current + Number(`0.${digits.join("")}`)
      const scale = SCALES[tokens[j] ?? ""]
      if (scale) {
        v *= scale
        j++
      }
      values.push(v)
      total = 0
      current = 0
      last = null
      any = false
      i = j
      return { values, next: i, ok }
    } else {
      break
    }
    any = true
    i++
    if (ordinal) {
      emit()
      break
    }
  }
  emit()
  return { values, next: Math.max(i, start + 1), ok }
}

function isNumberWord(t: string): boolean {
  return (
    t in UNITS || t in TEENS || t in TENS || t in ORDINAL_UNITS || t in ORDINAL_TEENS || t in ORDINAL_TENS ||
    t === "hundred" || t in SCALES
  )
}

/** Every number written in `sent` was said in `transcript`? */
export function checkSpokenNumbers(sent: string, transcript: string): NumberCheck {
  const written = writtenNumbers(sent)
  if (written.length === 0) return "ok"
  if (!transcript.trim()) return "unchecked"
  const heard = spokenNumbers(transcript)
  if (!heard.reliable) return "unchecked"
  const close = (a: number, b: number) => Math.abs(a - b) < 0.0051
  for (const forms of written) {
    if (heard.values.some((h) => forms.some((f) => close(f, h)))) continue
    // "$9.50" said "nine fifty", and "$0.85" said "eighty-five cents".
    const whole = Math.trunc(forms[0])
    const cents = Math.round((forms[0] - whole) * 100)
    const at = heard.values.findIndex((h) => close(h, whole))
    const short = cents > 0 && (whole === 0 ? heard.values.some((h) => close(h, cents)) : at >= 0 && close(heard.values[at + 1] ?? -1, cents))
    if (!short) return "mismatch"
  }
  return "ok"
}
