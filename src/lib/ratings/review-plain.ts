/**
 * What the Reviews page says about a guest's review: what went wrong, in the
 * guest's own words, and which order it was. Pure.
 *
 * About half of the low reviews on file carry no words at all (measured
 * 2026-12-22: 14 of 32), so nothing here guesses at one without any.
 */

/** One or two stars. The same line the Overview tile and the chat draw. */
export const LOW_STARS = 2
/** How far back the Reviews page, and what counts as waiting, look. */
export const REVIEW_DAYS = 30
export const isLow = (r: { rating: number }): boolean => r.rating <= LOW_STARS

export type ReviewReason = "missing" | "food" | "late" | "wrong"

export const REASON_WORDS: Record<ReviewReason, string> = {
  missing: "Something missing",
  food: "Cold, burned or not fresh",
  late: "Late or left at the wrong door",
  wrong: "Wrong order",
}

const RULES: Array<[ReviewReason, RegExp]> = [
  ["missing", /\bmissing\b|\bmissed\b|\bforg[eo]t|\bnever (got|get|received)\b|did(n['’]?t| not) (even )?(bring|get|include|add|receive|come with)|\bno (fries|drink|sauce|shake|toppings?|cheese)\b|\bleft out\b/i],
  ["food", /\bcold\b|\bfreez|\bfrozen\b|\bburn(ed|t)\b|\bnot fresh\b|\bstale\b|\bsoggy\b|\bhard\b(?! to)|\binedible\b|\bdry\b|\braw\b|\bundercooked\b|\bovercooked\b/i],
  ["late", /\blate\b|\bwaited\b|\btook (over|more|forever|so long|too long|an hour|\d+)|\bslow\b|\bwrong (apt|apartment|address|house|door|building)\b/i],
  ["wrong", /\bwrong (order|item|items|food|burger|drink|shake|thing)|\bnot what i ordered\b|\bdid(n['’]?t| not) (pay for|order)\b|\bsomeone else['’]?s\b/i],
]

/** Every reason a review names. Empty when it has no words, or names none of these. */
export function reasonsOf(text: string | null): ReviewReason[] {
  if (!text?.trim()) return []
  return RULES.filter(([, re]) => re.test(text)).map(([id]) => id)
}

export type ReasonCount = { key: ReviewReason; title: string; value: number }

export function countReasons(texts: ReadonlyArray<string | null>): ReasonCount[] {
  const n = new Map<ReviewReason, number>()
  for (const t of texts) for (const r of reasonsOf(t)) n.set(r, (n.get(r) ?? 0) + 1)
  return [...n].map(([key, value]) => ({ key, title: REASON_WORDS[key], value })).sort((a, b) => b.value - a.value || a.title.localeCompare(b.title))
}

/**
 * The order numbers a review's order can be stored under. Otter gives a review
 * the app's full order id and an order the short one printed on the ticket:
 * Uber Eats' is the last five characters, DoorDash's is the whole id, saved in
 * either case.
 */
export function orderNumbersFor(r: { platform: string; externalOrderId: string | null }): string[] {
  const id = r.externalOrderId?.trim()
  if (!id) return []
  if (r.platform === "ubereats") return [id.slice(-5).toUpperCase()]
  return [...new Set([id.toUpperCase(), id.toLowerCase()])]
}

export type OrderCandidate = { id: string; storeId: string; platform: string; number: string; at: Date }

/** Uber reuses its five characters within months, so an order counts only this long before its review. */
export const MATCH_DAYS = 45
const DAY_MS = 86_400_000

/** The newest order with the review's number, at its store and app, placed before it. */
export function matchOrder(
  r: { storeId: string; platform: string; externalOrderId: string | null; at: Date },
  orders: readonly OrderCandidate[],
): OrderCandidate | null {
  const numbers = new Set(orderNumbersFor(r))
  const until = r.at.getTime()
  let best: OrderCandidate | null = null
  for (const o of orders) {
    const at = o.at.getTime()
    if (o.storeId !== r.storeId || o.platform !== r.platform || !numbers.has(o.number)) continue
    // An order's time is the store's clock read as UTC, 7 or 8 hours behind the review's.
    if (at > until || at < until - MATCH_DAYS * DAY_MS) continue
    if (best === null || at > best.at.getTime()) best = o
  }
  return best
}

export function reviewsSentence(a: { all: number; low: number; withWords: number; top: ReasonCount | null; days: number }): string {
  if (a.all === 0) return `No reviews came in over the last ${a.days} days.`
  if (a.low === 0) return `None of the ${a.all} reviews in the last ${a.days} days was one or two stars.`
  const head = `${a.low} of ${a.all} reviews ${a.low === 1 ? "was" : "were"} one or two stars.`
  if (a.withWords === 0) return `${head} None of them says why.`
  if (!a.top) return `${head} ${a.withWords} of those ${a.withWords === 1 ? "has" : "have"} words.`
  const what = { missing: "something missing", food: "cold, burned or stale food", late: "a late or misplaced delivery", wrong: "the wrong order" }[a.top.key]
  return `${head} ${a.withWords} of those say why, and ${a.top.value} name${a.top.value === 1 ? "s" : ""} ${what}.`
}
