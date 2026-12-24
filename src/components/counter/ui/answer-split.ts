import { Children, cloneElement, Fragment, isValidElement, type ReactElement, type ReactNode } from "react"

/** What a phone shows before "More": about three lines. */
export const SHORT_CHARS = 105
/** Hiding less than this would cost a "More" to save one line. */
const WORTH_CHARS = 40

type Leaf = { node: ReactNode; text: string; atomic: boolean }

function textOf(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node)
  if (Array.isArray(node)) return node.map(textOf).join("")
  if (isValidElement(node)) return textOf((node as ReactElement<{ children?: ReactNode }>).props.children)
  return ""
}

/** The answer as a flat run of strings and whole elements (`<b>`, `<small>`). */
function leaves(node: ReactNode, out: Leaf[] = []): Leaf[] {
  Children.forEach(node, (n) => {
    if (n === null || n === undefined || typeof n === "boolean") return
    if (isValidElement(n) && n.type === Fragment) {
      leaves((n as ReactElement<{ children?: ReactNode }>).props.children, out)
      return
    }
    const plain = typeof n === "string" || typeof n === "number"
    // A plain <span> only carries a key; open it, so a cut can fall inside.
    if (isValidElement(n) && n.type === "span" && Object.keys(n.props as object).every((k) => k === "children")) {
      leaves((n as ReactElement<{ children?: ReactNode }>).props.children, out)
      return
    }
    out.push({ node: plain ? String(n) : n, text: textOf(n), atomic: !plain })
  })
  return out
}

/** Offsets just past each sentence's full stop. An initial ("Jordan C.") or "a.m." does not end one. */
function sentenceEnds(text: string): number[] {
  const ends: number[] = []
  for (const m of text.matchAll(/[.!?](?=\s|$)/g)) {
    const before = text.slice(0, m.index)
    if (m[0] === "." && (/(^|\s)[A-Z]$/.test(before) || /\b[ap]\.m$/.test(before) || /\b(vs|St|No)$/.test(before))) continue
    ends.push(m.index + 1)
  }
  return ends
}

/**
 * The part of an answer a phone shows first, and the rest of it.
 *
 * Always whole sentences: the first one however long it is, then as many more
 * as fit. `rest` is null when the whole answer is short enough to show. The
 * cut never falls inside a bold figure, and a `<small>` aside goes with the
 * rest.
 */
export function splitAnswer(children: ReactNode): { lead: ReactNode[]; rest: ReactNode[] | null } {
  const all = leaves(children)
  const total = all.reduce((n, l) => n + l.text.length, 0)
  const text = all.map((l) => l.text).join("")
  const whole = () => ({ lead: all.map((l, i) => keyed(l.node, i)), rest: null })
  if (total <= SHORT_CHARS) return whole()

  // Where a cut may not fall: strictly inside an element. An aside starts its own part.
  const blocked: Array<[number, number]> = []
  const ends = new Set(sentenceEnds(text))
  let at = 0
  for (const l of all) {
    if (l.atomic) blocked.push([at, at + l.text.length])
    if (at > 0 && isValidElement(l.node) && l.node.type === "small") ends.add(at)
    at += l.text.length
  }
  const cuts = [...ends].filter((e) => e < total && !blocked.some(([a, b]) => e > a && e < b)).sort((a, b) => a - b)
  if (cuts.length === 0) return whole()
  const cut = cuts.filter((c) => c <= SHORT_CHARS).at(-1) ?? cuts[0]
  if (text.slice(cut).trim().length < WORTH_CHARS) return whole()

  const lead: ReactNode[] = []
  const rest: ReactNode[] = []
  at = 0
  for (const l of all) {
    const end = at + l.text.length
    if (end <= cut) lead.push(l.node)
    else if (at >= cut) rest.push(l.node)
    else {
      lead.push(l.text.slice(0, cut - at))
      rest.push(l.text.slice(cut - at))
    }
    at = end
  }
  return { lead: lead.map(keyed), rest: rest.map(keyed) }
}

/** `cloneElement` only to give each piece its own key in its new list. */
function keyed(node: ReactNode, i: number): ReactNode {
  return isValidElement(node) ? cloneElement(node, { key: `a${i}` }) : node
}
