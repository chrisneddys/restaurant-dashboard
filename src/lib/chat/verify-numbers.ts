import type { FiledReturn, ReturnPart } from "./return"

/**
 * THE ANSWER CHECK.
 *
 * Every dollar amount and percentage the answer prints — in the figures, the
 * verdict and the paragraph — has to be a number one of this turn's lookups
 * returned, or one plainly worked out from them. Whatever is not gets named
 * under the answer as unchecked, so a figure the model made up (or summed
 * wrongly) can never pass as one the dashboard reported.
 *
 * Pure and deterministic: no model call, no clock, no database. It runs on the
 * parts the stream already delivered, the same way `selectFiledReturn` does,
 * so a live turn and a reopened thread get the same verdict.
 *
 * What counts as "from the data", for a claimed value v shown at some
 * precision (tolerance t, half its last shown digit):
 *   - any number a tool returned, as is; a fraction ×100 for a percent
 *     (0.253 shown as 25.3%), cents ÷100 for a dollar amount;
 *   - a column total or average — every value under one key across an array
 *     of rows, which is how "the week's total" or "a day" is read off rows;
 *   - the sum of two numbers that sit together (two stores combined);
 *   - the difference of two numbers that sit together — fields of one row,
 *     or one field across rows or lookups ("$120 more than last week");
 *   - one of those as a percent of another, or the percent change between two.
 * Signs are ignored: "down $120" is a claim about 120.
 *
 * It does not catch a number taken from the wrong row. It catches the
 * number that is in no row at all, which is the failure that matters for
 * "only real numbers".
 */

const FILE_RETURN = "fileReturn"

interface NumberCheck {
  /** Per filed figure, in order: true when its value could not be matched. */
  figures: boolean[]
  /** The unmatched amounts as the answer printed them, deduped, in reading order. */
  unchecked: string[]
}

interface Claim {
  text: string
  value: number
  tol: number
  percent: boolean
  /** A bare count with a unit word ("17 items"); fast-lane answers only. */
  count?: boolean
  /** Where the claim starts in the text it was read from. */
  at: number
}

const AMOUNT = String.raw`(?:\d+(?:,\d{3})*(?:\.\d+)?|\.\d+)`
const CLAIM_RE = new RegExp(
  String.raw`(\$\s?-?${AMOUNT}(?:\s?(?:thousand|million|billion|[kKmMbB])\b)?)|(-?${AMOUNT}\s?%)`,
  "g",
)
const NUM_RE = new RegExp(`-?${AMOUNT}`, "g")
/** Dates and clock times inside a returned string are not amounts: "2026-11-03", "10:30". */
const NOT_AMOUNT_RE = /\d{4}-\d{2}-\d{2}(?:T[\d:.]+Z?)?|\b\d{1,2}:\d{2}(?::\d{2})?\b/g

function parseNumber(raw: string): number | null {
  const n = Number(raw.replace(/,/g, ""))
  return Number.isFinite(n) ? n : null
}

/**
 * Half the last digit shown: "$48,912" → 0.5, "66.2%" → 0.05, "$48.9k" → 50.
 * A round figure ("$49,000", "about $2,000") may be a rounding, but only a
 * close one: half a percent of itself, so "$2,000" cannot stand for $1,600.
 */
function toleranceFor(digits: string, scale: number, value: number): number {
  const clean = digits.replace(/,/g, "").replace(/^-/, "")
  const dot = clean.indexOf(".")
  if (dot >= 0) return 0.5 * 10 ** -(clean.length - dot - 1) * scale
  const zeros = clean.match(/0+$/)?.[0].length ?? 0
  const exact = 0.5 * scale
  return zeros >= 3 && clean.length > zeros ? Math.max(exact, value * 0.005) : exact
}

const SCALE: Record<string, number> = { k: 1e3, thousand: 1e3, m: 1e6, million: 1e6, b: 1e9, billion: 1e9 }

export function claimsIn(text: string): Claim[] {
  const out: Claim[] = []
  for (const m of text.matchAll(CLAIM_RE)) {
    const token = (m[1] ?? m[2]).trim()
    const percent = Boolean(m[2])
    const suffix = token.match(/(thousand|million|billion|[kKmMbB])$/)?.[0]?.toLowerCase()
    const digits = token.replace(/(thousand|million|billion|[kKmMbB])$/, "").replace(/[$%\s]/g, "")
    const scale = suffix ? SCALE[suffix] : 1
    const n = parseNumber(digits)
    if (n === null) continue
    const value = Math.abs(n) * scale
    // 0 and 100% match almost anything and say nothing worth checking.
    if (value === 0 || (percent && value === 100)) continue
    out.push({ text: token, value, tol: toleranceFor(digits, scale, value), percent, at: m.index ?? 0 })
  }
  return out
}

interface Sources {
  /** Every number returned, plus each array-of-rows column total. */
  all: number[]
  /**
   * Sets a two-number working-out may draw from: the numeric fields of one
   * object (cost beside sales), and the values of one key wherever it occurs
   * (this week's net sales and last week's). Pairing across ALL numbers would
   * match nearly any percentage by chance once a turn has read a few hundred
   * of them, which would make the check say nothing.
   */
  groups: number[][]
}

const GROUP_CAP = 80

/** What one turn's lookups returned, read for checking. */
function sourceNumbers(outputs: readonly unknown[]): Sources {
  const seen = new Set<number>()
  const groups: number[][] = []
  const byKey = new Map<string, number[]>()
  const add = (n: number) => {
    if (Number.isFinite(n) && n !== 0) seen.add(Math.abs(n))
  }
  const walk = (v: unknown, depth: number): void => {
    if (depth > 12 || v == null) return
    if (typeof v === "number") return add(v)
    if (typeof v === "string") {
      for (const m of v.replace(NOT_AMOUNT_RE, " ").matchAll(NUM_RE)) {
        const n = parseNumber(m[0])
        if (n !== null) add(n)
      }
      return
    }
    if (Array.isArray(v)) {
      const sums = new Map<string, number>()
      const counts = new Map<string, number>()
      for (const item of v) {
        walk(item, depth + 1)
        if (item && typeof item === "object" && !Array.isArray(item)) {
          for (const [k, x] of Object.entries(item)) {
            if (typeof x === "number" && Number.isFinite(x)) {
              sums.set(k, (sums.get(k) ?? 0) + x)
              counts.set(k, (counts.get(k) ?? 0) + 1)
            }
          }
        }
      }
      if (v.length > 1) {
        for (const [k, s] of sums) {
          add(s)
          // "$412 a day" is the column total over the rows that carry it.
          add(s / (counts.get(k) ?? v.length))
          const list = byKey.get(`\u03a3${k}`) ?? []
          list.push(Math.abs(s))
          byKey.set(`\u03a3${k}`, list)
        }
      }
      return
    }
    if (typeof v === "object") {
      const siblings: number[] = []
      for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
        if (typeof x === "number" && Number.isFinite(x) && x !== 0) {
          siblings.push(Math.abs(x))
          const list = byKey.get(k) ?? []
          list.push(Math.abs(x))
          byKey.set(k, list)
        }
        walk(x, depth + 1)
      }
      if (siblings.length > 1) groups.push(siblings.slice(0, GROUP_CAP))
    }
  }
  for (const o of outputs) walk(o, 0)
  for (const list of byKey.values()) if (list.length > 1) groups.push([...new Set(list)].slice(0, GROUP_CAP))
  return { all: [...seen], groups }
}

function near(a: number, b: number, tol: number): boolean {
  return Math.abs(a - b) <= tol + 1e-9
}

function matches(claim: Claim, sources: Sources): boolean {
  const { value: v, tol } = claim
  for (const s of sources.all) {
    if (near(s, v, tol)) return true
    // A 0.253 fraction printed as 25.3%; cents printed as dollars.
    if (claim.percent ? near(s * 100, v, tol) : near(s / 100, v, tol)) return true
  }
  // Worked out from two numbers that sit together. Only reached for the few
  // claims a direct lookup missed.
  for (const g of sources.groups) {
    for (let i = 0; i < g.length; i++) {
      const a = g[i]
      for (let j = 0; j < g.length; j++) {
        if (i === j) continue
        const b = g[j]
        if (!claim.percent && (near(Math.abs(a - b), v, tol) || (i < j && near(a + b, v, tol)))) return true
        if (claim.percent) {
          if (near((a / b) * 100, v, tol)) return true
          if (near((Math.abs(a - b) / b) * 100, v, tol)) return true
        }
      }
    }
  }
  return false
}

function partName(p: ReturnPart): string {
  return p.toolName ?? p.type.replace(/^tool-/, "")
}

const cache = new WeakMap<readonly ReturnPart[], Map<string, NumberCheck>>()

/**
 * Check one answer against the lookups that produced it.
 *
 * In a turn that called no data tool only the filed figures and verdict are
 * checked: a refusal or a clarifying question has nothing to check against,
 * and flagging every number in its paragraph would bury the one place the
 * reader is told why there is no answer.
 */
export function checkAnswerNumbers(
  parts: readonly ReturnPart[],
  filed: FiledReturn | null,
  body: string,
): NumberCheck {
  const key = `${filed?.verdict ?? ""}\u0000${(filed?.figures ?? []).map((f) => f.value).join("\u0001")}\u0000${body}`
  const hit = cache.get(parts)?.get(key)
  if (hit) return hit

  const available = parts.filter(
    (p) => p && typeof p.type === "string" && p.state === "output-available" && partName(p) !== FILE_RETURN,
  )
  const outputs = available.map((p) => p.output)
  const figures = (filed?.figures ?? []).map(() => false)
  let result: NumberCheck = { figures, unchecked: [] }

  // A fast-lane answer carries the brief's own check list: it is checked
  // against that, the strict way (see `checkAgainstBrief`). An older stored
  // fast answer without one falls through to the general check below.
  const briefList = available
    .filter((p) => partName(p) === BRIEF_TOOL)
    .map((p) => (p.output as { check?: unknown } | null | undefined)?.check)
    .find(isBriefCheckList)

  if (briefList) {
    result = checkAgainstBrief(briefList, filed, body)
  } else {
    const sources = sourceNumbers(outputs)
    const unchecked: string[] = []
    const flag = (c: Claim) => {
      if (!unchecked.includes(c.text)) unchecked.push(c.text)
    }
    ;(filed?.figures ?? []).forEach((f, i) => {
      const bad = claimsIn(f.value).filter((c) => !matches(c, sources))
      if (bad.length > 0) {
        figures[i] = true
        bad.forEach(flag)
      }
    })
    // Filed figures and the verdict must come from this turn's lookups, so they
    // are checked even when none ran. The paragraph is checked only when one
    // did: a refusal or a clarifying question has nothing to check against.
    const prose = outputs.length > 0 ? `${filed?.verdict ?? ""}\n${body}` : (filed?.verdict ?? "")
    for (const c of claimsIn(prose)) if (!matches(c, sources)) flag(c)
    result = { figures, unchecked }
  }

  const byKey = cache.get(parts) ?? new Map<string, NumberCheck>()
  byKey.set(key, result)
  cache.set(parts, byKey)
  return result
}

/** The line printed under an answer with unchecked amounts, or null when everything matched. */
export function uncheckedLine(unchecked: readonly string[]): string | null {
  if (unchecked.length === 0) return null
  const list = unchecked.slice(0, 6).join(", ")
  const more = unchecked.length > 6 ? ` and ${unchecked.length - 6} more` : ""
  return unchecked.length === 1
    ? `Not checked: ${list} doesn't match any number the chat looked up. Treat it as unverified.`
    : `Not checked: ${list}${more} don't match any number the chat looked up. Treat them as unverified.`
}


/* ── The fast lane: checked against the brief it was written from ──────── */

/**
 * The fast lane's tool part: the brief the answer was written from. Its
 * output carries `check` (a `BriefCheckList`), so the client and a reopened
 * thread check a fast answer the same strict way the server does.
 */
export const BRIEF_TOOL = "readBusinessBrief"

/**
 * WHY A FAST ANSWER IS NOT CHECKED THE GENERAL WAY.
 *
 * The general check above pairs numbers that sit together, and a brief's
 * facts put every window's `laborPct` under one key, every week's `kept`
 * under another: pairing all of them, a made-up percent between 0.1% and 60%
 * passed 590 times in 600 (review of 2026-12-20). So a fast answer is checked
 * against a short, explicit list instead:
 *
 *   - dollar amounts: every amount the brief TEXT prints (the model read
 *     that), every raw window field, and two kinds of working-out the brief
 *     invites — the change in one field between the two windows of a
 *     comparison it prints, and the gap between two stores in one window;
 *   - percents: every percent (and "pts" change) the brief text prints, the
 *     raw window ratios, and three derived ones — kept as a share of sales in
 *     one window, a field's change between the two windows of a printed
 *     comparison, and a store's share of all-stores sales in one window.
 *     Each carries WHAT it measures (labor, food, kept, sales, price, checks,
 *     rain) and WHICH windows; a claimed percent is matched only against
 *     entries of the measure named just before it and the windows named in
 *     its sentence, when the sentence names them;
 *   - counts: a bare number with a unit word ("17 items", "9 invoices",
 *     "24 hours") against the counts the brief prints and their all-store sums.
 */
export type PercentKind = "labor" | "food" | "kept" | "sales" | "price" | "checks" | "rain"

export interface BriefCheckList {
  v: 1
  amounts: number[]
  counts: number[]
  /** `[value in percent, measure or null, windows (empty = any)]` */
  percents: Array<[number, PercentKind | null, string[]]>
}

function isBriefCheckList(x: unknown): x is BriefCheckList {
  if (!x || typeof x !== "object") return false
  const o = x as Partial<BriefCheckList>
  return o.v === 1 && Array.isArray(o.amounts) && Array.isArray(o.counts) && Array.isArray(o.percents)
}

const KIND_WORDS: Array<[PercentKind, RegExp]> = [
  ["labor", /\b(?:labou?r|payroll|wages?)\b/gi],
  ["food", /\b(?:food|cogs)\b/gi],
  ["kept", /\b(?:kept|keep|keeps|margin|profit|bottom line)\b/gi],
  ["sales", /\b(?:sales|sold|revenue)\b/gi],
  ["price", /\b(?:prices?|priced|paid|median)\b/gi],
  ["checks", /\b(?:on[- ]time|checks?)\b/gi],
  ["rain", /\b(?:rain|chance)\b/gi],
]

/** Longest phrases first, each masked once matched: "same days last week" is not also "last week". */
const WINDOW_WORDS: Array<[string, RegExp]> = [
  ["sameDaysLastWeek", /\bsame days (?:of )?last week\b/gi],
  ["sameDayLastWeek", /\bsame (?:day|\w+day) last week\b|\blast (?:mon|tues|wednes|thurs|fri|satur|sun)day\b/gi],
  ["weekToDate", /\b(?:so far )?this week(?: so far)?\b|\bweek[- ]to[- ]date\b/gi],
  ["weekBefore", /\b(?:the )?week before\b/gi],
  ["lastWeek", /\blast week\b/gi],
  ["yesterday", /\byesterday\b/gi],
  ["today", /\btoday\b/gi],
  ["weeks", /\bweek of\b|\b\d+ weeks\b|\bby week\b|\bweekly\b/gi],
]

/** The brief's comparisons, as it prints them: now, then. */
const PAIRS: Array<[string, string]> = [
  ["yesterday", "sameDayLastWeek"],
  ["weekToDate", "sameDaysLastWeek"],
  ["lastWeek", "weekBefore"],
]

const UNIT_WORDS =
  "items?|ingredients?|products?|invoices?|bills?|orders?|tickets?|hours?|hrs?|checks?|tasks?|crew|people|staff|employees?|shifts?|slots?|days?|weeks?|stores?|locations?|sold|units?|guests?"
const COUNT_RE = new RegExp(
  String.raw`(?<![\d.,$#\w])(\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?)(?!\s*%)\s+(?:(?:more|fewer|extra|new|open|late|missed|urgent|scheduled|other|total|different|menu|crew)\s+){0,2}(?:${UNIT_WORDS})\b`,
  "gi",
)
const PTS_RE = /([+\u2212-]?\d+(?:\.\d+)?)\s?pts\b/g

/** "17 items", "9 invoices", "24 hours" — a bare count the brief has to hold. */
function countClaimsIn(text: string): Claim[] {
  const out: Claim[] = []
  for (const m of text.matchAll(COUNT_RE)) {
    const n = parseNumber(m[1])
    if (n === null || n === 0) continue
    out.push({ text: m[0].trim(), value: Math.abs(n), tol: toleranceFor(m[1], 1, Math.abs(n)), percent: false, count: true, at: m.index ?? 0 })
  }
  return out
}

interface Span {
  start: number
  end: number
}

/** Sentences: split at a full stop (not "vs."), "!" or "?" followed by space, and at line ends. */
function sentencesOf(text: string): Span[] {
  const out: Span[] = []
  let start = 0
  for (const m of text.matchAll(/(?<!\bvs)[.!?](?=\s|$)|\n/g)) {
    const end = (m.index ?? 0) + m[0].length
    out.push({ start, end })
    start = end
  }
  if (start < text.length) out.push({ start, end: text.length })
  return out
}

function windowsIn(sentence: string): string[] {
  let rest = sentence
  const found: string[] = []
  for (const [key, re] of WINDOW_WORDS) {
    rest = rest.replace(re, (hit) => {
      if (!found.includes(key)) found.push(key)
      return " ".repeat(hit.length)
    })
  }
  return found
}

function kindsIn(text: string): Array<{ kind: PercentKind; at: number }> {
  const out: Array<{ kind: PercentKind; at: number }> = []
  for (const [kind, re] of KIND_WORDS) for (const m of text.matchAll(re)) out.push({ kind, at: m.index ?? 0 })
  return out.sort((a, b) => a.at - b.at)
}

/**
 * What a percent at `at` measures: the nearest measure word before it since
 * the previous figure; else, if the words after it up to the next figure name
 * exactly one measure ("a 12.4% margin"; "of sales" is the denominator, not a
 * measure), that; else the nearest measure word
 * earlier in its sentence; else unknown (matched against every measure).
 */
function kindAt(text: string, sentence: Span, at: number, prevEnd: number, nextStart: number): PercentKind | null {
  const segStart = Math.max(sentence.start, prevEnd)
  const before = kindsIn(text.slice(segStart, at))
  if (before.length > 0) return before[before.length - 1].kind
  // "of sales" after a percent names its denominator, not what it measures.
  const tail = text.slice(at, Math.min(sentence.end, nextStart)).replace(/\bof (?:net |all |total )?sales\b/gi, " ")
  const after = new Set(kindsIn(tail).map((k) => k.kind))
  if (after.size === 1) return [...after][0]
  const earlier = kindsIn(text.slice(sentence.start, at))
  return earlier.length > 0 ? earlier[earlier.length - 1].kind : null
}

interface PlacedClaim extends Claim {
  kind: PercentKind | null
  windows: string[]
}

/** Every claim in a text, with the measure and windows its words give it. */
function placedClaims(text: string): PlacedClaim[] {
  const claims = [...claimsIn(text), ...countClaimsIn(text)].sort((a, b) => a.at - b.at)
  const sentences = sentencesOf(text)
  return claims.map((c, i) => {
    const s = sentences.find((x) => c.at >= x.start && c.at < x.end) ?? { start: 0, end: text.length }
    const prev = claims[i - 1]
    const next = claims[i + 1]
    const prevEnd = prev && prev.at >= s.start ? prev.at + prev.text.length : s.start
    const nextStart = next ? next.at : text.length
    return {
      ...c,
      kind: c.percent ? kindAt(text, s, c.at, prevEnd, nextStart) : null,
      windows: windowsIn(text.slice(s.start, s.end)),
    }
  })
}

/** A date, a clock time, a list number or an invoice number is not a count. */
const NOT_COUNT_RE = new RegExp(
  String.raw`\d{4}-\d{2}-\d{2}|\b\d{1,2}:\d{2}\b|#\S+|^\s*\d+\.\s|\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+\d{1,2}\b|\$\s?-?${AMOUNT}(?:\s?[kKmMbB]\b)?|-?${AMOUNT}\s?%`,
  "gm",
)

const r4 = (n: number) => Math.round(n * 10_000) / 10_000

interface WindowLike {
  from?: string
  to?: string
  netSales: number
  kept: number
  laborDollars: number
  laborPct: number
  foodCostDollars: number
  foodCostPct: number
}
interface FactsLike {
  windows?: Record<string, WindowLike>
  weeks?: WindowLike[]
  days?: Array<{ netSales: number }>
  perStore?: Array<{ windows: Record<string, WindowLike> }>
  stores?: unknown[]
  today?: { netSalesSoFar: number | null; priorSameTime: number | null } | null
  topSellers?: Array<{ qty: number; revenue: number }>
  priceMovers?: Array<{ latest: number; median: number; change: number; movePct: number }>
  invoices?: { inReview: number; sample: Array<{ total: number }> } | null
  inventory?: Array<{ reorderNow: number; reorderSoon: number; urgent: string[] }> | null
  checks?: Array<{ onTimePct: number | null; missed: number; late: number; open: number }> | null
  crew?: Array<{ date: string; scheduledHours: number | null; shifts: number; openSlots: number }> | null
  weather?: Array<{ rainChancePct: number | null }> | null
}

const MONEY_FIELDS: Array<[keyof WindowLike, PercentKind]> = [
  ["netSales", "sales"],
  ["kept", "kept"],
  ["laborDollars", "labor"],
  ["foodCostDollars", "food"],
]

/**
 * The list a fast answer is checked against, built once from the brief the
 * model read. Small on purpose: every entry is either printed in the brief
 * text or one of the few working-outs named above.
 */
export function briefCheckList(brief: { text: string; facts: unknown }): BriefCheckList {
  const facts = (brief.facts ?? {}) as FactsLike
  const amounts: number[] = []
  const counts: number[] = []
  const percents: BriefCheckList["percents"] = []
  const amount = (n: number | null | undefined) => {
    if (typeof n === "number" && Number.isFinite(n) && n !== 0) amounts.push(r4(Math.abs(n)))
  }
  const count = (n: number | null | undefined) => {
    if (typeof n === "number" && Number.isFinite(n) && n !== 0) counts.push(r4(Math.abs(n)))
  }
  const percent = (n: number | null | undefined, kind: PercentKind | null, windows: string[]) => {
    if (typeof n === "number" && Number.isFinite(n) && n !== 0) percents.push([r4(Math.abs(n)), kind, windows])
  }

  // 1. What the text prints, read the way an answer is read.
  const text = brief.text ?? ""
  for (const c of placedClaims(text)) {
    if (c.percent) percent(c.value, c.kind, c.windows)
    else if (c.count) count(c.value)
    else amount(c.value)
  }
  for (const s of sentencesOf(text)) {
    const sentence = text.slice(s.start, s.end)
    const windows = windowsIn(sentence)
    for (const m of sentence.matchAll(PTS_RE)) {
      const at = s.start + (m.index ?? 0)
      const n = parseNumber(m[1].replace("\u2212", "-"))
      if (n !== null) percent(n, kindAt(text, s, at, s.start, s.end), windows)
    }
    for (const m of sentence.replace(NOT_COUNT_RE, " ").matchAll(NUM_RE)) count(parseNumber(m[0]))
  }

  // 2. The raw window fields and the working-outs the brief invites.
  const all = facts.windows ?? {}
  const scopes: Array<Record<string, WindowLike>> = [all, ...(facts.perStore ?? []).map((s) => s.windows ?? {})]
  const windowFields = (w: WindowLike, keys: string[]) => {
    for (const [f] of MONEY_FIELDS) amount(w[f] as number)
    percent(w.laborPct * 100, "labor", keys)
    percent(w.foodCostPct * 100, "food", keys)
    if (w.netSales > 0) percent((w.kept / w.netSales) * 100, "kept", keys)
  }
  for (const [i, scope] of scopes.entries()) {
    for (const [key, w] of Object.entries(scope)) {
      windowFields(w, [key])
      // A store's share of all-stores sales, in the same window.
      if (i > 0 && all[key]?.netSales > 0) percent((w.netSales / all[key].netSales) * 100, "sales", [key])
    }
    for (const [now, then] of PAIRS) {
      const a = scope[now]
      const b = scope[then]
      if (!a || !b) continue
      for (const [f, kind] of MONEY_FIELDS) {
        const x = a[f] as number
        const y = b[f] as number
        amount(x - y)
        if (y !== 0) percent((x / y - 1) * 100, kind, [now, then])
      }
      percent((a.laborPct - b.laborPct) * 100, "labor", [now, then])
      percent((a.foodCostPct - b.foodCostPct) * 100, "food", [now, then])
    }
  }
  // The gap between two stores in one window.
  const stores = (facts.perStore ?? []).map((s) => s.windows ?? {})
  for (let i = 0; i < stores.length; i++) {
    for (let j = i + 1; j < stores.length; j++) {
      for (const [key, w] of Object.entries(stores[i])) {
        const o = stores[j][key]
        if (o) for (const [f] of MONEY_FIELDS) amount((w[f] as number) - (o[f] as number))
      }
    }
  }
  for (const w of facts.weeks ?? []) {
    const keys = ["weeks", ...Object.entries(all).filter(([, x]) => x.from === w.from && x.to === w.to).map(([k]) => k)]
    windowFields(w, keys)
  }
  for (const d of facts.days ?? []) amount(d.netSales)
  const t = facts.today
  if (t) {
    amount(t.netSalesSoFar)
    amount(t.priorSameTime)
    if (t.netSalesSoFar != null && t.priorSameTime) {
      amount(t.netSalesSoFar - t.priorSameTime)
      percent((t.netSalesSoFar / t.priorSameTime - 1) * 100, "sales", ["today"])
    }
  }
  for (const x of facts.topSellers ?? []) {
    amount(x.revenue)
    count(x.qty)
  }
  for (const m of facts.priceMovers ?? []) {
    amount(m.latest)
    amount(m.median)
    amount(m.change)
    percent(m.movePct * 100, "price", [])
  }
  if (facts.invoices) {
    count(facts.invoices.inReview)
    for (const s of facts.invoices.sample) amount(s.total)
  }
  const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0)
  if (facts.inventory) {
    for (const s of facts.inventory) {
      count(s.reorderNow)
      count(s.reorderSoon)
      count(s.urgent.length)
    }
    count(sum(facts.inventory.map((s) => s.reorderNow)))
    count(sum(facts.inventory.map((s) => s.reorderSoon)))
    count(sum(facts.inventory.map((s) => s.reorderNow + s.reorderSoon)))
  }
  if (facts.checks) {
    for (const s of facts.checks) {
      percent(s.onTimePct, "checks", [])
      count(s.missed)
      count(s.late)
      count(s.open)
    }
    count(sum(facts.checks.map((s) => s.missed)))
    count(sum(facts.checks.map((s) => s.late)))
    count(sum(facts.checks.map((s) => s.open)))
  }
  if (facts.crew) {
    const byDate = new Map<string, { hours: number; shifts: number; open: number }>()
    for (const c of facts.crew) {
      count(c.scheduledHours)
      count(c.shifts)
      count(c.openSlots)
      const d = byDate.get(c.date) ?? { hours: 0, shifts: 0, open: 0 }
      d.hours += c.scheduledHours ?? 0
      d.shifts += c.shifts
      d.open += c.openSlots
      byDate.set(c.date, d)
    }
    for (const d of byDate.values()) {
      count(d.hours)
      count(d.shifts)
      count(d.open)
    }
  }
  for (const w of facts.weather ?? []) percent(w.rainChancePct, "rain", [])
  count(facts.stores?.length)
  count(facts.weeks?.length)
  count(facts.days?.length)

  return { v: 1, amounts: [...new Set(amounts)], counts: [...new Set(counts)], percents }
}

function matchesBrief(c: PlacedClaim, list: BriefCheckList): boolean {
  const { value: v, tol } = c
  if (c.count) return list.counts.some((n) => near(n, v, tol))
  if (!c.percent) return list.amounts.some((n) => near(n, v, tol))
  return list.percents.some(
    ([n, kind, windows]) =>
      near(n, v, tol) &&
      (c.kind === null || kind === null || kind === c.kind) &&
      (c.windows.length === 0 || windows.length === 0 || windows.some((w) => c.windows.includes(w))),
  )
}

function checkAgainstBrief(list: BriefCheckList, filed: FiledReturn | null, body: string): NumberCheck {
  const unchecked: string[] = []
  const flag = (c: Claim) => {
    if (!unchecked.includes(c.text)) unchecked.push(c.text)
  }
  const figures = (filed?.figures ?? []).map((f) => {
    // The label says what the figure measures ("Labor last week"); only the
    // value's own numbers are checked.
    const head = `${f.label ?? ""}: `
    const bad = placedClaims(`${head}${f.value}`).filter((c) => c.at >= head.length && !matchesBrief(c, list))
    bad.forEach(flag)
    return bad.length > 0
  })
  // The brief IS this turn's lookup, so the paragraph is always checked.
  for (const c of placedClaims(`${filed?.verdict ?? ""}\n${body}`)) if (!matchesBrief(c, list)) flag(c)
  return { figures, unchecked }
}

/**
 * The same check, server side, for a fast-lane answer: every amount, percent
 * and count in the figures, verdict and prose against the brief it was
 * written from. The route logs the result and sends it with the turn's
 * metadata.
 */
export function checkBriefAnswer(
  brief: { text: string; facts: unknown },
  filed: FiledReturn | null,
  body: string,
): NumberCheck {
  return checkAgainstBrief(briefCheckList(brief), filed, body)
}
