import { EMAIL } from "@/lib/email-colors"
import { escapeEmailHtml as esc } from "@/lib/checks/email"
import type { ShownMove } from "@/lib/counter/shown-unit"

/**
 * The weekly price email ("Price watch", owner 2026-12-19): every Monday,
 * which prices went up enough to be worth a call to the vendor, what to say,
 * and where the same product is listed for less. Pure: the reads and the send
 * are `send.ts`, the web look-up is `research.ts`.
 *
 * Every figure is `loadPriceMoves`' (`@/lib/counter/price-move`, the one
 * function that owns a price move): the latest price against the item's own
 * usual price (trailing 120-day median), in the unit the item is shown in (`shown-unit.ts`), and the dollars a
 * month at the last 30 days' volume. So a row here reads the same as the
 * Prices page.
 *
 * ONE PAGE, ALWAYS (owner 2026-12-19: "it needs to always fit into one
 * page"). However many prices move, the email shows at most `FULL_CARDS`
 * increases in full, `SHORT_LINES` more as one line each (name, percent, dollars; the prices are a tap away), then a count with a
 * link, and at most `DROP_LINES` decreases. A week with twenty increases is
 * the same length as a week with eight.
 *
 * Email HTML: tables, inline styles, a 600px column, the system font stack,
 * one image (the logo). Every text cell sets its own colour on its own
 * background, like the inventory email.
 */

/** Who gets it when `PRICE_WATCH_EMAIL_TO` is not set. The owner asked for this address on 2026-12-19. */
export const DEFAULT_PRICE_WATCH_TO: readonly string[] = ["chris@chrisneddys.com"]

/** `PRICE_WATCH_EMAIL_TO` (comma or semicolon separated) when it names anyone, else the default list. */
export function priceWatchRecipients(env: string | undefined = process.env.PRICE_WATCH_EMAIL_TO): string[] {
  const listed = [...new Set((env ?? "").split(/[,;]/).map((s) => s.trim()).filter((s) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)))]
  return listed.length > 0 ? listed : [...DEFAULT_PRICE_WATCH_TO]
}

/** The JobRun name each weekly send is recorded under, one row per account and week. */
export const PRICE_WATCH_JOB = "prices.weekly-email"

/** A price counts as moved when it is this far from the item's usual price (a fraction)... */
export const MIN_MOVE = 0.03
/** ...and the move is worth at least this many dollars a month at the last 30 days' volume. */
export const MIN_DOLLARS = 20
/** Increases shown in full: what to say, and where it is listed for less. */
export const FULL_CARDS = 3
/** Increases after those, one line each. */
export const SHORT_LINES = 4
/** Decreases, one line each. */
export const DROP_LINES = 3

/** What the look-up found for one item: who lists it, at what, and the page it was read on. */
export type Research = { seller: string; price: string; url: string }

/** The newest invoice line for an item: who it comes from and what the vendor calls it. */
export type WatchSource = { vendor: string; product: string }

export type WatchItem = Pick<ShownMove, "id" | "name" | "recipeUnit" | "baseline" | "latest" | "move" | "boughtText" | "impact30"> & {
  source?: WatchSource | null
  research?: Research | null
}

export type PriceWatch = { up: WatchItem[]; down: WatchItem[] }

/**
 * The prices worth a line: not held (a pack read wrong is not a price), moved
 * at least `MIN_MOVE` and worth at least `MIN_DOLLARS` a month. Biggest
 * dollars first on both sides.
 */
export function pickPriceWatch(moves: Iterable<ShownMove>): PriceWatch {
  const up: WatchItem[] = []
  const down: WatchItem[] = []
  for (const m of moves) {
    if (m.held || !Number.isFinite(m.move) || !Number.isFinite(m.impact30)) continue
    if (m.move >= MIN_MOVE && m.impact30 >= MIN_DOLLARS) up.push(m)
    else if (m.move <= -MIN_MOVE && m.impact30 <= -MIN_DOLLARS) down.push(m)
  }
  up.sort((a, b) => b.impact30 - a.impact30)
  down.sort((a, b) => a.impact30 - b.impact30)
  return { up, down }
}

// ---------------------------------------------------------------------------
// The words
// ---------------------------------------------------------------------------

const count = (n: number) => Math.round(n).toLocaleString("en-US")
/** "$241", whole dollars. */
export const dollars = (n: number) => `$${count(Math.abs(n))}`
/** A price for one: cents need a third digit ("$0.346"), dollars do not ("$3.56"). */
export function unitPrice(n: number): string {
  return `$${n.toFixed(Math.abs(n) < 1 ? 3 : 2)}`
}
/** "+3.0%" / "−22%": one decimal under 10%, none above. */
export function pctWords(move: number): string {
  const p = Math.abs(move) * 100
  return `${move < 0 ? "−" : "+"}${p < 10 ? p.toFixed(1) : p.toFixed(0)}%`
}
const NUMBER_WORDS = ["No", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten"]
const numberWord = (n: number) => NUMBER_WORDS[n] ?? count(n)

/** "One price went up. Five came down." */
export function headlineWords(w: PriceWatch): string {
  const up = w.up.length
  const down = w.down.length
  if (up === 0 && down === 0) return "No price moved much this week."
  const ups = up === 0 ? "No price went up much." : `${numberWord(up)} price${up === 1 ? "" : "s"} went up.`
  return down === 0 ? ups : `${ups} ${numberWord(down)} came down.`
}

/** The sentence under the headline: the net dollars a month across every price that moved. */
export function netWords(w: PriceWatch): string {
  const net = [...w.up, ...w.down].reduce((sum, m) => sum + m.impact30, 0)
  const lead = "This is your latest invoice price for each item against what you usually pay for it."
  if (w.up.length === 0 && w.down.length === 0) return `${lead} Nothing moved ${count(MIN_MOVE * 100)}% or more.`
  if (Math.abs(net) < 1) return `${lead} Net, it comes out even.`
  return `${lead} Net, you are paying about ${dollars(net)} ${net > 0 ? "more" : "less"} a month.`
}

const moveLine = (m: WatchItem) => `${unitPrice(m.baseline)} → ${unitPrice(m.latest)} per ${m.recipeUnit}`

/** What to say on the call, from the item's own figures. */
export function whatToSay(m: WatchItem): string {
  return `"We bought ${m.boughtText} of ${m.name} in the last 30 days. It went from ${unitPrice(m.baseline)} to ${unitPrice(m.latest)} per ${m.recipeUnit}, about ${dollars(m.impact30)} more a month. Can you hold us at ${unitPrice(m.baseline)}?"`
}

/** "Sysco · ROLL POTATO 3.5": who it comes from and what they call it, when the newest invoice line is known. */
export function sourceWords(m: WatchItem): string {
  return m.source ? [m.source.vendor, m.source.product].filter(Boolean).join(" · ") : ""
}

/** How the email is cut to one page. */
export function onePage(w: PriceWatch): { cards: WatchItem[]; lines: WatchItem[]; moreUp: number; drops: WatchItem[]; moreDown: number } {
  const cards = w.up.slice(0, FULL_CARDS)
  const lines = w.up.slice(FULL_CARDS, FULL_CARDS + SHORT_LINES)
  const drops = w.down.slice(0, DROP_LINES)
  return { cards, lines, moreUp: w.up.length - cards.length - lines.length, drops, moreDown: w.down.length - drops.length }
}

export type PriceWatchEmailInput = {
  watch: PriceWatch
  /** "Mon, Dec 21": the day it is sent, in Los Angeles. */
  dateLabel: string
  /** The dashboard's address, no trailing slash. Empty leaves the logo and the button out. */
  baseUrl: string
}

export type PriceWatchEmail = { subject: string; html: string; text: string }

const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif"
const WHITE = "#ffffff"
const GOOD = "#1a7f4b"
const BRAND = "Chris N Eddy's AI"

export function subjectFor(w: PriceWatch): string {
  const up = w.up.length
  if (up === 0) return "Price watch: no price went up much this week"
  return `Price watch: ${up} price${up === 1 ? "" : "s"} went up, ${dollars(w.up.reduce((s, m) => s + m.impact30, 0))} more a month`
}

function capsHtml(words: string): string {
  return `<tr><td style="padding:18px 20px 8px;background:${WHITE};font-family:${FONT};font-size:11px;font-weight:bold;letter-spacing:1px;text-transform:uppercase;color:${EMAIL.ink2}">${esc(words)}</td></tr>`
}

function boxHtml(title: string, inner: string): string {
  return `<div style="background:${EMAIL.paper};border-radius:8px;padding:10px 12px;margin-top:10px;font-family:${FONT};font-size:14px;line-height:1.45;color:${EMAIL.ink}"><div style="font-size:10px;font-weight:bold;letter-spacing:1px;text-transform:uppercase;color:${EMAIL.ink2};margin-bottom:3px">${esc(title)}</div>${inner}</div>`
}

function cardHtml(m: WatchItem): string {
  const from = sourceWords(m) ? `<div style="font-size:12px;color:${EMAIL.ink2};margin-top:2px">${esc(sourceWords(m))}</div>` : ""
  const found = m.research
    ? boxHtml("Listed elsewhere", `${esc(m.research.seller)} lists it at ${esc(m.research.price)}. <a href="${esc(m.research.url)}" style="color:${EMAIL.ink};font-weight:bold">See the listing</a> and check the pack matches before you call.`)
    : ""
  return `<tr><td style="padding:0 20px 12px;background:${WHITE}">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:separate;border:1px solid ${EMAIL.line};border-left:5px solid ${EMAIL.bad};border-radius:10px;background:${WHITE}"><tr><td style="padding:12px 14px;background:${WHITE};font-family:${FONT};color:${EMAIL.ink}">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
<td style="font-family:${FONT};font-size:17px;font-weight:bold;color:${EMAIL.ink}">${esc(m.name)}</td>
<td align="right" style="font-family:${FONT};font-size:17px;font-weight:bold;color:${EMAIL.bad};white-space:nowrap">${esc(pctWords(m.move))}</td>
</tr></table>
${from}<div style="font-size:13px;color:${EMAIL.ink2};margin-top:2px">${esc(moveLine(m))} · about <b style="color:${EMAIL.ink}">${esc(dollars(m.impact30))} more a month</b></div>
${boxHtml("What to say", esc(whatToSay(m)))}
${found}
</td></tr></table>
</td></tr>`
}

function lineHtml(m: WatchItem, color: string): string {
  const cell = `padding:8px 0;border-bottom:1px solid ${EMAIL.line};font-family:${FONT};font-size:14px;background:${WHITE}`
  return `<tr>
<td style="${cell};color:${EMAIL.ink}">${esc(m.name)}</td>
<td align="right" style="${cell};color:${color};white-space:nowrap;padding-left:10px">${esc(pctWords(m.move))}</td>
<td align="right" style="${cell};color:${EMAIL.ink};white-space:nowrap;padding-left:10px">${m.impact30 < 0 ? "−" : "+"}${esc(dollars(m.impact30))}/mo</td>
</tr>`
}

function listHtml(items: WatchItem[], color: string, more: string | null): string {
  const tail = more ? `<div style="font-family:${FONT};font-size:13px;color:${EMAIL.ink2};padding-top:8px">${more}</div>` : ""
  return `<tr><td style="padding:0 20px;background:${WHITE}"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse">${items.map((m) => lineHtml(m, color)).join("\n")}</table>${tail}</td></tr>`
}

const lineText = (m: WatchItem) => `- ${m.name}: ${pctWords(m.move)}, ${m.impact30 < 0 ? "−" : "+"}${dollars(m.impact30)}/mo`

/** The weekly price email: subject, HTML and the plain-text alternative. Pure. */
export function priceWatchEmail(input: PriceWatchEmailInput): PriceWatchEmail {
  const { watch } = input
  const baseUrl = input.baseUrl.replace(/\/+$/, "")
  const pricesUrl = baseUrl ? `${baseUrl}/dashboard/invoices/prices` : ""
  const page = onePage(watch)
  const subject = subjectFor(watch)
  const head = headlineWords(watch)
  const net = netWords(watch)
  const caption = `Price watch · ${input.dateLabel}`
  const moreUp = page.moreUp > 0 ? `and ${count(page.moreUp)} more went up` : null
  const moreDown = page.moreDown > 0 ? `and ${count(page.moreDown)} more came down` : null
  const linked = (words: string | null) => (words === null ? null : pricesUrl ? `<a href="${esc(pricesUrl)}" style="color:${EMAIL.ink2}">${esc(words)}</a>` : esc(words))

  const logo = baseUrl
    ? `<img src="${esc(`${baseUrl}/logo-ai.png`)}" width="190" height="50" alt="${esc(BRAND)}" style="display:block;width:190px;height:auto;border:0;outline:none;text-decoration:none;font-family:${FONT};font-size:15px;font-weight:bold;color:${EMAIL.ink}">`
    : esc(BRAND)

  const html = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><meta name="supported-color-schemes" content="light"><title>${esc(subject)}</title></head>
<body style="margin:0;padding:0;background:${EMAIL.paper}">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${EMAIL.paper}"><tr><td align="center" style="padding:16px 8px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:600px;background:${WHITE};border:1px solid ${EMAIL.line};border-radius:12px;border-collapse:separate">
<tr><td style="padding:14px 20px;background:${WHITE};border-bottom:1px solid ${EMAIL.line}"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
<td style="font-family:${FONT};font-size:11px;letter-spacing:1px;text-transform:uppercase;color:${EMAIL.ink2};background:${WHITE}">${esc(caption)}</td>
<td align="right" style="font-family:${FONT};font-size:15px;font-weight:bold;color:${EMAIL.ink};background:${WHITE}">${logo}</td>
</tr></table></td></tr>
<tr><td style="padding:20px 20px 4px;background:${WHITE};font-family:${FONT}">
<div style="font-size:24px;line-height:1.25;font-weight:bold;color:${EMAIL.ink}">${esc(head)}</div>
<div style="font-size:15px;line-height:1.5;color:${EMAIL.ink2};margin-top:8px">${esc(net)}</div>
</td></tr>
${page.cards.length > 0 ? capsHtml("Went up · worth a call") : ""}
${page.cards.map(cardHtml).join("\n")}
${page.lines.length > 0 || moreUp ? (page.lines.length > 0 ? capsHtml("Also went up") + "\n" : "") + listHtml(page.lines, EMAIL.bad, linked(moreUp)) : ""}
${page.drops.length > 0 ? capsHtml("Came down") + "\n" + listHtml(page.drops, GOOD, linked(moreDown)) : ""}
${pricesUrl ? `<tr><td style="padding:18px 20px 4px;background:${WHITE}"><table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td style="background:${EMAIL.ink};border-radius:8px"><a href="${esc(pricesUrl)}" style="display:inline-block;padding:9px 16px;font-family:${FONT};font-size:15px;font-weight:bold;color:${WHITE};text-decoration:none">Open Prices in the dashboard</a></td></tr></table></td></tr>` : ""}
<tr><td style="padding:14px 20px 18px;background:${WHITE};font-family:${FONT};font-size:12px;line-height:1.45;color:${EMAIL.ink2}">${esc(FOOTER)}</td></tr>
</table>
</td></tr></table>
</body></html>`

  const text = [
    subject,
    caption,
    "",
    head,
    net,
    "",
    ...page.cards.flatMap((m) => [
      `${m.name.toUpperCase()} ${pctWords(m.move)}`,
      ...(sourceWords(m) ? [sourceWords(m)] : []),
      `${moveLine(m)} · about ${dollars(m.impact30)} more a month`,
      `What to say: ${whatToSay(m)}`,
      ...(m.research ? [`Listed elsewhere: ${m.research.seller} lists it at ${m.research.price}. ${m.research.url}`] : []),
      "",
    ]),
    ...(page.lines.length > 0 ? ["ALSO WENT UP", ...page.lines.map(lineText)] : []),
    ...(moreUp ? [moreUp, ""] : page.lines.length > 0 ? [""] : []),
    ...(page.drops.length > 0 ? ["CAME DOWN", ...page.drops.map(lineText)] : []),
    ...(moreDown ? [moreDown, ""] : page.drops.length > 0 ? [""] : []),
    ...(pricesUrl ? [`Open Prices: ${pricesUrl}`, ""] : []),
    FOOTER,
  ].join("\n")

  return { subject, html, text }
}

export const FOOTER =
  `Every price is from your own invoices: the latest against the item's usual price over the last 120 days, at the last 30 days' volume. ` +
  `A price shows here when it moved ${Math.round(MIN_MOVE * 100)}% or more and that is worth $${MIN_DOLLARS} a month or more. ` +
  `"Listed elsewhere" is looked up on the web each week and left out when nothing comparable is found.`
