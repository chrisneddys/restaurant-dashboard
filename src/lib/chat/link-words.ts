import type { AnswerLink } from "./links-for"

/**
 * An answer's own words, turned into links where they name a record its
 * look-ups returned. Pure and client-safe: types only from `links-for.ts`.
 */

export type LinkedText = Array<string | { text: string; link: AnswerLink }>

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

/**
 * The words that mean exactly one page. A word two records share ("Dec 22" at
 * three stores, two bills for the same amount) opens neither: a link to the
 * wrong one is worse than none.
 */
export function wordIndex(links: readonly AnswerLink[]): Map<string, AnswerLink> {
  const index = new Map<string, AnswerLink>()
  const shared = new Set<string>()
  for (const link of links) {
    for (const w of link.words) {
      if (w.length < 3 || shared.has(w)) continue
      const was = index.get(w)
      if (was && was.href !== link.href) {
        index.delete(w)
        shared.add(w)
      } else index.set(w, link)
    }
  }
  return index
}

/** One matcher for an answer: its paragraphs share the "first mention only" memory. */
export function linker(links: readonly AnswerLink[]): (text: string) => LinkedText {
  const index = wordIndex(links)
  if (index.size === 0) return (text) => [text]
  const words = [...index.keys()].sort((a, b) => b.length - a.length)
  const re = new RegExp(`(?<![\\p{L}\\p{N}$])(?:${words.map(escape).join("|")})(?![\\p{L}\\p{N}]|[.,]\\d)`, "gu")
  const used = new Set<string>()

  return (text) => {
    const out: LinkedText = []
    let from = 0
    for (const m of text.matchAll(re)) {
      const link = index.get(m[0])
      if (!link || used.has(link.href)) continue
      const end = m.index + m[0].length
      // "Dec 1 – 7" is a span, not the 1st.
      if (link.kind === "day" && (/^\s*[–-]\s*[\p{L}\d]/u.test(text.slice(end)) || /[–-]\s*$/.test(text.slice(0, m.index)))) continue
      used.add(link.href)
      if (m.index > from) out.push(text.slice(from, m.index))
      out.push({ text: m[0], link })
      from = end
    }
    if (from < text.length) out.push(text.slice(from))
    return out
  }
}

/** The links whose words appear in the text, in the order they are said. */
export function linksNamedIn(text: string, links: readonly AnswerLink[]): AnswerLink[] {
  return linker(links)(text).flatMap((p) => (typeof p === "string" ? [] : [p.link]))
}

const RECORDS: ReadonlySet<AnswerLink["kind"]> = new Set(["invoice", "order", "review", "person", "check"])
const MAX_OPEN = 3

/**
 * The single records an answer is about, for its "Open" rows: the ones it
 * names, and the only one of its kind the look-ups found. Records already in
 * a table on screen are left out, since their rows open them.
 */
export function recordsToOpen(text: string, links: readonly AnswerLink[], onScreen: ReadonlySet<string>): AnswerLink[] {
  const named = linksNamedIn(text, links).filter((l) => RECORDS.has(l.kind))
  const alone = [...RECORDS].flatMap((kind) => {
    const all = links.filter((l) => l.kind === kind)
    return all.length === 1 ? all : []
  })
  const seen = new Set(onScreen)
  return [...named, ...alone].filter((l) => !seen.has(l.href) && seen.add(l.href)).slice(0, MAX_OPEN)
}
