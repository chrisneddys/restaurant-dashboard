import { EMAIL, oklchToHex } from "@/lib/email-colors"
import { escapeEmailHtml as esc } from "@/lib/checks/email"
import { addDays, laInstant } from "@/lib/checks/time"
import { countWeekFrom, countWeekOf, type CountWeek } from "@/lib/inventory/count-week"
import {
  calendarWeekLabel, num, qtyWords, STATUS_WORDS, usdWords, whoWords,
  type PlainStatus, type Tally,
} from "@/lib/counter/inventory-plain"
import type { LatestBoard, LatestStretchRow, PlainRow } from "@/lib/counter/adapters/inventory-plain"
import { hintEmailWords, type MoveHint, type MoveStore } from "@/lib/counter/inventory-moves"

/**
 * The weekly inventory email (owner-approved wireframe, 2026-12-17: "Sent by
 * itself every Monday morning ... One email, all three stores, worst items
 * first. If a store has not done it yet, the email says so."). Pure: the
 * board comes in from `loadLatestBoard`, the week before's missing dollars
 * from `loadWeekBeforeDollars`, and this file only words and lays them out.
 * Every figure is the board's own; an unknown one is left out or said to be
 * unknown, never guessed.
 *
 * Email HTML: tables, inline styles, a 600px column, the system font stack,
 * no web fonts and no images but the logo. Every text cell sets its own
 * colour on its own background, so a dark-mode client that inverts the page
 * inverts all of it together and nothing ends up dark on dark.
 *
 * The word rule (2026-12-06) holds here too: nothing a person reads says
 * "count". It is "inventory", and "done".
 */

/**
 * Who gets it when `INVENTORY_EMAIL_TO` is not set. The owner asked for this
 * address on 2026-12-16.
 */
export const DEFAULT_INVENTORY_EMAIL_TO: readonly string[] = ["chris@chrisneddys.com"]

/** `INVENTORY_EMAIL_TO` (comma or semicolon separated) when it names anyone, else the default list. */
export function inventoryEmailRecipients(env: string | undefined = process.env.INVENTORY_EMAIL_TO): string[] {
  const listed = [...new Set((env ?? "").split(/[,;]/).map((s) => s.trim()).filter((s) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)))]
  return listed.length > 0 ? listed : [...DEFAULT_INVENTORY_EMAIL_TO]
}

/** Whether `s` looks like one email address (the `?to=` of a manual send). */
export function isEmailAddress(s: string | null | undefined): s is string {
  return typeof s === "string" && /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/.test(s.trim())
}

// ---------------------------------------------------------------------------
// When it goes out
// ---------------------------------------------------------------------------

/** The inventory week that most recently ended (Mon 4:00 am LA turnover): the one the email is about. */
export function emailWeek(now: Date): CountWeek {
  return countWeekFrom(addDays(countWeekOf(now).startDay, -7))
}

/**
 * When the email for `week` may go out by itself: from Monday 8:00 am LA, the
 * morning after its Sunday, to Wednesday 4:00 am LA, when a late inventory can
 * no longer be filed to it. Outside that the scheduled run sends nothing.
 */
export function sendWindow(week: Pick<CountWeek, "endDay">): { opens: Date; closes: Date } {
  return { opens: laInstant(addDays(week.endDay, 1), 8 * 60), closes: laInstant(addDays(week.endDay, 3), 4 * 60) }
}

export function inSendWindow(now: Date): boolean {
  const { opens, closes } = sendWindow(emailWeek(now))
  return now.getTime() >= opens.getTime() && now.getTime() < closes.getTime()
}

/** The JobRun name each weekly send is recorded under, one row per account and week. */
export const INVENTORY_EMAIL_JOB = "inventory.weekly-email"

/** A send still RUNNING this recently is taken as in progress, so a second call does not send again. */
export const IN_PROGRESS_MS = 10 * 60_000

export type EmailRun = { status: string; startedAt: Date; metadata: unknown }

/**
 * Whether the week's email already went to this account, from the job's runs
 * since the week ended: a SUCCESS for the account and week, or one still
 * RUNNING that started in the last ten minutes. A forced send (`?force=1`) to
 * one address is not the weekly email and never counts.
 */
export function alreadySent(runs: ReadonlyArray<EmailRun>, accountId: string, weekStartDay: string, now: Date): boolean {
  return runs.some((r) => {
    const m = (r.metadata ?? {}) as { accountId?: unknown; week?: unknown; forced?: unknown }
    if (m.accountId !== accountId || m.week !== weekStartDay || m.forced === true) return false
    if (r.status === "SUCCESS") return true
    return r.status === "RUNNING" && now.getTime() - r.startedAt.getTime() < IN_PROGRESS_MS
  })
}

// ---------------------------------------------------------------------------
// The words
// ---------------------------------------------------------------------------

/** "Sun Dec 13", from "2026-12-13". */
export function endDayWords(day: string): string {
  const d = new Date(`${day}T12:00:00Z`)
  const wd = d.toLocaleDateString("en-US", { timeZone: "UTC", weekday: "short" })
  const md = d.toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric" })
  return `${wd} ${md}`
}

export function subjectFor(week: Pick<CountWeek, "endDay">): string {
  return `Inventory for the week ending ${endDayWords(week.endDay)}`
}

/** The one sentence under an item: what is missing out of what was had, or what is left against what sold. Null when a figure it needs is unknown. */
export function itemSentence(row: Pick<PlainRow, "figs" | "unit">): string | null {
  const f = row.figs
  const u = row.unit
  if (!u) return null
  if (f.tag === "missing" && f.missing !== null && f.had !== null) {
    const cost = f.dollars !== null && f.dollars >= 1 ? ` About ${usdWords(f.dollars)}.` : ""
    return `${qtyWords(f.missing, u)} missing out of ${num(f.had)}.${cost}`
  }
  if (f.tag === "over" && f.left !== null && f.sold !== null) {
    return `${qtyWords(f.left, u)} left on the shelf, only ${num(f.sold)} sold all week.`
  }
  return null
}

/** A store's card, decided: its week's figures, or why there are none. */
export type StoreCard =
  | { kind: "week"; row: LatestStretchRow; week: NonNullable<LatestStretchRow["week"]>; who: string; items: PlainRow[]; more: number; before: Tally | null }
  | { kind: "none"; row: LatestStretchRow; words: string }

/** At most this many items per store, worst first; the rest are "+ N more". */
export const ITEMS_PER_STORE = 6

/**
 * Which week each store shows. The board's latest week is used only when its
 * closing inventory is filed to the week the email is about; otherwise the
 * card says plainly what is missing.
 */
export function storeCards(board: LatestBoard, week: Pick<CountWeek, "start" | "end">, before: ReadonlyMap<string, Tally>): StoreCard[] {
  return board.stores.map((row) => {
    const name = row.store.name
    const at = row.last ? new Date(row.last.at).getTime() : null
    if (at === null || at < week.start.getTime()) {
      return { kind: "none", row, words: `${name} has not done last week's inventory yet.` }
    }
    if (at >= week.end.getTime()) {
      return { kind: "none", row, words: `${name} has already done this week's inventory, so last week's figures are in the dashboard, not here.` }
    }
    if (!row.week) {
      return { kind: "none", row, words: `${name} did last week's inventory, its first. Figures start once it has the inventory before to compare with.` }
    }
    const flagged = row.week.rows.filter((r) => r.figs.tag === "missing" || r.figs.tag === "over")
    return {
      kind: "week",
      row,
      week: row.week,
      who: whoWords({ ...row.last!, minutes: null }),
      items: flagged.slice(0, ITEMS_PER_STORE),
      more: Math.max(0, flagged.length - ITEMS_PER_STORE),
      before: before.get(row.store.id) ?? null,
    }
  })
}

export type Headline = { big: string; change: { words: string; dir: "up" | "down" | "same" } | null }

/**
 * "About $529 of food is missing across your 3 stores", and the change from
 * the week before when every store in the total has a priced week before.
 */
export function headline(cards: ReadonlyArray<StoreCard>): Headline {
  const total = cards.length
  const done = cards.filter((c): c is Extract<StoreCard, { kind: "week" }> => c.kind === "week")
  if (done.length === 0) {
    return { big: total === 1 ? `No figures from ${cards[0].row.store.name} for last week yet` : "No store has figures for last week yet", change: null }
  }
  const scope =
    done.length === 1 ? `at ${done[0].row.store.name}` : done.length === total ? `across your ${total} stores` : `across ${done.length} of your ${total} stores`
  // Every item's missing food, whatever its tag: the headline is not "missing a lot".
  const priced = done.map((c) => c.week.tally.allMissingDollars).filter((d): d is number => d !== null)
  if (priced.length === 0) return { big: `No food with a price on file is missing ${scope}`, change: null }
  const now = priced.reduce((a, b) => a + b, 0)
  const big = `About ${usdWords(now)} of food is missing ${scope}`
  const was = done.map((c) => c.before?.allMissingDollars ?? null)
  if (done.some((c) => c.week.tally.allMissingDollars === null) || was.some((d) => d === null)) return { big, change: null }
  const d = Math.round(now) - Math.round((was as number[]).reduce((a, b) => a + b, 0))
  if (d === 0) return { big, change: { words: "Same as the week before", dir: "same" } }
  return { big, change: { words: `${d > 0 ? "▲" : "▼"} ${usdWords(d)} ${d > 0 ? "more" : "less"} than the week before`, dir: d > 0 ? "up" : "down" } }
}

// ---------------------------------------------------------------------------
// Colours (email clients understand neither oklch() nor CSS variables)
// ---------------------------------------------------------------------------

/**
 * The light-theme values of `--ct-store-1…3` and `--ct-good` in
 * `src/styles/counter.css`, turned into hex once. The weekly-email test fails
 * if counter.css moves away from these.
 */
export const STORE_ACCENT_TOKENS = ["oklch(53% 0.090 195)", "oklch(48% 0.170 30)", "oklch(36% 0.130 295)"] as const
export const GOOD_TOKEN = "oklch(47% 0.098 160)"
const STORE_HEX = STORE_ACCENT_TOKENS.map(oklchToHex)
const GOOD = oklchToHex(GOOD_TOKEN)

/** The store's colour by its place in the account's list, as `storeAccent` gives it on screen. */
export function storeHex(accent: string, index: number): string {
  const m = /--ct-store-(\d)/.exec(accent)
  const i = m ? Number(m[1]) - 1 : index % 3
  return STORE_HEX[((i % 3) + 3) % 3]
}

/** The bar's three parts, as in the wireframe: sold, left on the shelf, missing. */
const BAR = { sold: "#3f4652", left: "#a3abb8", missing: "#d2452f" } as const
const TAG_HEX: Record<PlainStatus, string> = { missing: EMAIL.bad, over: EMAIL.warn, ok: GOOD, cant: EMAIL.ink3 }
const WHITE = "#ffffff"
const BRAND = "Chris N Eddy's"
const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif"

// ---------------------------------------------------------------------------
// The email
// ---------------------------------------------------------------------------

export type WeeklyEmailInput = {
  board: LatestBoard
  /** "Did this move?" questions not answered yet (`boardHints`). Left out: none. */
  hints?: ReadonlyArray<MoveHint>
  /** The week the email is about (`emailWeek`). */
  week: CountWeek
  /** Each store's week before its latest, by store id. A store missing here has no week before. */
  before: ReadonlyMap<string, Tally>
  /** The dashboard's address, no trailing slash ("https://…"). Empty leaves the logo and buttons out. */
  baseUrl: string
}

export type WeeklyEmail = { subject: string; html: string; text: string }

/** The bar as table cells: sold, moved to another store, left, missing. Nothing when the item's shares are unknown. */
function barHtml(row: PlainRow): string {
  const b = row.bar
  if (!b) return ""
  // Logged losses are old log entries (nobody logs now); they ride with "sold" so the bar stays three parts.
  const parts = [
    { share: b.sold + b.logged, color: BAR.sold },
    // Sent to another store: its own part, so it does not read as sold.
    { share: b.moved, color: EMAIL.ink3 },
    { share: b.left, color: BAR.left },
    { share: b.missing, color: BAR.missing },
  ].filter((p) => p.share > 0)
  const cells = parts
    .map((p) => `<td width="${Math.max(1, Math.round(p.share * 100))}%" style="background:${p.color};height:8px;font-size:0;line-height:0">&nbsp;</td>`)
    .join("")
  const f = row.figs
  const label = `sold ${f.sold ?? "unknown"}, left ${f.left ?? "unknown"}, missing ${f.missing ?? "unknown"}`
  return `<table role="img" aria-label="${esc(label)}" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;margin-top:6px;border-radius:4px;overflow:hidden"><tr>${cells}</tr></table>`
}

function pillHtml(tag: PlainStatus): string {
  return `<span style="display:inline-block;font-size:12px;font-weight:bold;color:${TAG_HEX[tag]};border:1px solid ${TAG_HEX[tag]};border-radius:99px;padding:1px 8px;white-space:nowrap">${esc(STATUS_WORDS[tag])}</span>`
}

function trioHtml(t: Tally): string {
  const cell = (n: number, words: string, color: string) =>
    `<td width="33%" style="background:${EMAIL.paper};border-radius:8px;padding:8px 10px;font-family:${FONT};font-size:12px;color:${EMAIL.ink2}"><div style="font-size:20px;font-weight:bold;color:${color}">${num(n)}</div>${words}</td>`
  const gap = `<td width="6" style="font-size:0;line-height:0">&nbsp;</td>`
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:separate"><tr>${cell(t.ok, "add up", GOOD)}${gap}${cell(t.missing, "missing a lot", EMAIL.bad)}${gap}${cell(t.over, "over-ordered", EMAIL.warn)}</tr></table>`
}

function cardHtml(card: StoreCard, index: number, baseUrl: string): string {
  const store = card.row.store
  const c = storeHex(store.accent, index)
  const row = (inner: string, pad = "12px 0 0") => `<tr><td style="padding:${pad};font-family:${FONT};font-size:15px;color:${EMAIL.ink}">${inner}</td></tr>`
  const rows: string[] = [row(`<div style="font-size:20px;font-weight:bold;color:${c}">${esc(store.name)}</div>`, "0")]
  if (card.kind === "none") {
    rows.push(row(esc(card.words), "6px 0 0"))
  } else {
    rows.push(row(`<div style="font-size:13px;color:${EMAIL.ink2}">${esc(card.who)}</div>`, "2px 0 0"))
    rows.push(row(trioHtml(card.week.tally), "10px 0 0"))
    for (const r of card.items) {
      const line = itemSentence(r)
      rows.push(row(`<b>${esc(r.name)}</b> ${pillHtml(r.figs.tag)}${line ? `<div style="font-size:14px;color:${EMAIL.ink2};margin-top:3px">${esc(line)}</div>` : ""}${barHtml(r)}`))
    }
    if (card.more > 0) rows.push(row(`<span style="font-size:14px;color:${EMAIL.ink2}">+ ${num(card.more)} more</span>`, "10px 0 0"))
    if (card.items.length === 0) rows.push(row(`<span style="font-size:14px;color:${EMAIL.ink2}">Nothing is missing a lot or over-ordered.</span>`))
  }
  if (baseUrl) {
    const href = esc(`${baseUrl}/dashboard/count?store=${encodeURIComponent(store.id)}`)
    rows.push(row(`<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td style="background:${c};border-radius:8px"><a href="${href}" style="display:inline-block;padding:9px 16px;font-family:${FONT};font-size:15px;font-weight:bold;color:${WHITE};text-decoration:none">Open ${esc(store.name)}</a></td></tr></table>`, "14px 0 0"))
  }
  return `<tr><td style="padding:0 14px 14px;background:${WHITE}">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:separate;border:1px solid ${EMAIL.line};border-top:6px solid ${c};border-radius:10px;background:${WHITE}"><tr><td style="padding:14px;background:${WHITE}">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
${rows.join("\n")}
</table>
</td></tr></table>
</td></tr>`
}

function cardText(card: StoreCard): string[] {
  const name = card.row.store.name
  if (card.kind === "none") return [name.toUpperCase(), card.words]
  const t = card.week.tally
  return [
    name.toUpperCase(),
    card.who,
    `${num(t.ok)} add up · ${num(t.missing)} missing a lot · ${num(t.over)} over-ordered`,
    ...card.items.map((r) => {
      const line = itemSentence(r)
      return `- ${r.name} (${STATUS_WORDS[r.figs.tag]})${line ? `: ${line}` : ""}`
    }),
    ...(card.more > 0 ? [`+ ${num(card.more)} more`] : []),
    ...(card.items.length === 0 ? ["Nothing is missing a lot or over-ordered."] : []),
  ]
}

export const FOOTER = "Missing means bought, not sold and not on the shelf. It is an estimate of waste."

// ---------------------------------------------------------------------------
// Moved between stores
// ---------------------------------------------------------------------------

/** One move in the email: "Potato rolls: 5 cases, Hollywood to Glendale (Tue, Chris)". */
export type EmailMove = { id: string; name: string; words: string; from: MoveStore; to: MoveStore; day: string; by: string | null }

const dayFmt = new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", weekday: "short" })

/**
 * Every move between stores in the weeks the email shows, once each (a move
 * is in both stores' weeks: out of one, into the other). Only the stores with
 * a week in the email, so a move is never listed beside figures that are not.
 */
export function emailMoves(cards: ReadonlyArray<StoreCard>): EmailMove[] {
  const seen = new Map<string, EmailMove>()
  for (const card of cards) {
    if (card.kind !== "week") continue
    const here = card.row.store
    for (const r of card.week.rows) {
      for (const m of r.moves) {
        if (seen.has(m.id)) continue
        const [from, to] = m.dir === "out" ? [here, m.store] : [m.store, here]
        seen.set(m.id, { id: m.id, name: r.name, words: m.words, from, to, day: dayFmt.format(new Date(m.saidAt)), by: m.by })
      }
    }
  }
  return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name) || a.from.name.localeCompare(b.from.name))
}

export function emailMoveWords(m: EmailMove): string {
  return `${m.name}: ${m.words}, ${m.from.name} to ${m.to.name} (${m.day}${m.by ? `, ${m.by}` : ""})`
}

/** The questions about stores whose weeks are both in the email. */
export function emailHints(cards: ReadonlyArray<StoreCard>, hints: ReadonlyArray<MoveHint>): MoveHint[] {
  const shown = new Set(cards.filter((c) => c.kind === "week").map((c) => c.row.store.id))
  return hints.filter((h) => shown.has(h.from.id) && shown.has(h.to.id))
}

export const MOVES_TITLE = "Moved between stores this week"

function movesHtml(moves: ReadonlyArray<EmailMove>, hints: ReadonlyArray<MoveHint>, stores: ReadonlyArray<MoveStore>, baseUrl: string): string {
  if (moves.length === 0 && hints.length === 0) return ""
  const hex = (st: MoveStore) => storeHex(st.accent, Math.max(0, stores.findIndex((x) => x.id === st.id)))
  const line = (color: string, inner: string) =>
    `<tr><td style="padding:8px 0 0;background:${WHITE}"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse"><tr><td style="border-left:4px solid ${color};background:${EMAIL.paper};padding:8px 12px;font-family:${FONT};font-size:14px;color:${EMAIL.ink}">${inner}</td></tr></table></td></tr>`
  const rows = [
    `<tr><td style="padding:0;background:${WHITE};font-family:${FONT};font-size:18px;font-weight:bold;color:${EMAIL.ink}">${esc(MOVES_TITLE)}</td></tr>`,
    ...moves.map((m) => line(hex(m.to), `<b>${esc(m.name)}:</b> ${esc(`${m.words}, ${m.from.name} to ${m.to.name} (${m.day}${m.by ? `, ${m.by}` : ""})`)}`)),
    ...hints.map((h) => {
      const link = baseUrl
        ? ` <a href="${esc(`${baseUrl}/dashboard/count?store=${encodeURIComponent(h.from.id)}&tab=moves`)}" style="color:${EMAIL.ink};text-decoration:underline">Answer in the app</a>`
        : " Answer in the app."
      return line(EMAIL.bad, `<b>Did this move?</b> ${esc(hintEmailWords(h))}${link}`)
    }),
  ]
  return `<tr><td style="padding:4px 14px 14px;background:${WHITE}">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
${rows.join("\n")}
</table>
</td></tr>`
}

function movesText(moves: ReadonlyArray<EmailMove>, hints: ReadonlyArray<MoveHint>, baseUrl: string): string[] {
  if (moves.length === 0 && hints.length === 0) return []
  return [
    MOVES_TITLE.toUpperCase(),
    ...moves.map((m) => `- ${emailMoveWords(m)}`),
    ...hints.map((h) => `- Did this move? ${hintEmailWords(h)} Answer in the app${baseUrl ? `: ${baseUrl}/dashboard/count?store=${encodeURIComponent(h.from.id)}&tab=moves` : "."}`),
    "",
  ]
}

/** The weekly inventory email: subject, HTML and the plain-text alternative. Pure. */
export function weeklyInventoryEmail(input: WeeklyEmailInput): WeeklyEmail {
  const { board, week, before } = input
  const baseUrl = input.baseUrl.replace(/\/+$/, "")
  const cards = storeCards(board, week, before)
  const top = headline(cards)
  const moves = emailMoves(cards)
  const hints = emailHints(cards, input.hints ?? [])
  const stores = board.stores.map((r) => r.store)
  const subject = subjectFor(week)
  const weekOf = `Week of ${calendarWeekLabel(week.start)}`
  const changeHex = top.change?.dir === "up" ? EMAIL.bad : top.change?.dir === "down" ? GOOD : EMAIL.ink2

  const logo = baseUrl
    ? `<tr><td align="center" style="background:${WHITE};padding:18px;border-bottom:1px solid ${EMAIL.line}"><img src="${esc(`${baseUrl}/logo.png`)}" width="170" height="96" alt="${esc(BRAND)}" style="display:block;width:170px;max-width:60%;height:auto;border:0;outline:none;text-decoration:none;font-family:${FONT};font-size:18px;font-weight:bold;color:${EMAIL.ink}"></td></tr>`
    : `<tr><td align="center" style="background:${WHITE};padding:18px;border-bottom:1px solid ${EMAIL.line};font-family:${FONT};font-size:20px;font-weight:bold;color:${EMAIL.ink}">${esc(BRAND)}</td></tr>`

  const html = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><meta name="supported-color-schemes" content="light"><title>${esc(subject)}</title></head>
<body style="margin:0;padding:0;background:${EMAIL.paper}">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${EMAIL.paper}"><tr><td align="center" style="padding:16px 8px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:600px;background:${WHITE};border:1px solid ${EMAIL.line};border-radius:12px;border-collapse:separate">
${logo}
<tr><td align="center" style="padding:20px 20px 16px;background:${WHITE};font-family:${FONT}">
<div style="font-size:11px;letter-spacing:1px;text-transform:uppercase;color:${EMAIL.ink2}">${esc(weekOf)}</div>
<div style="font-size:24px;line-height:1.25;font-weight:bold;color:${EMAIL.ink};margin-top:8px">${esc(top.big)}</div>
${top.change ? `<div style="font-size:15px;font-weight:bold;color:${changeHex};margin-top:8px">${esc(top.change.words)}</div>` : ""}
</td></tr>
${cards.map((c, i) => cardHtml(c, i, baseUrl)).join("\n")}
${movesHtml(moves, hints, stores, baseUrl)}
<tr><td align="center" style="padding:12px 16px 18px;background:${WHITE};font-family:${FONT};font-size:12px;color:${EMAIL.ink2}">${esc(FOOTER)}</td></tr>
</table>
</td></tr></table>
</body></html>`

  const text = [
    subject,
    weekOf,
    "",
    top.big,
    ...(top.change ? [top.change.words] : []),
    "",
    ...cards.flatMap((c) => [
      ...cardText(c),
      ...(baseUrl ? [`Open ${c.row.store.name}: ${baseUrl}/dashboard/count?store=${encodeURIComponent(c.row.store.id)}`] : []),
      "",
    ]),
    ...movesText(moves, hints, baseUrl),
    FOOTER,
  ].join("\n")

  return { subject, html, text }
}
