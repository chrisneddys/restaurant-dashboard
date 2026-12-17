import type { Layer } from "@/lib/counter/count-layers"
import { canonicalizeUnit } from "@/lib/unit-conversion"
import { inUnit, num, qtyWords, typedWords, type DisplayUnit, type PlainFigures } from "@/lib/counter/inventory-plain"

/**
 * Moves between stores, made plain (owner's ask, 2026-12-17: "should also be
 * represented in the figures so they can see what and how much got moved").
 * Pure, beside `inventory-plain.ts`: how a move is shown, where a move is put
 * at each store (`planMove`: since the last inventory, the week on screen or
 * the week before, the receiving store's open stretch included), and the
 * "Did this move?" question. The sheet and the server run the same rule.
 *
 * The figures themselves are the item flow's (`counter/item-flow.ts`, the one
 * owner of short): a move is moved out at one store and moved in at the
 * other. Nothing here works a figure out again; the question only reads the
 * figures the screens already show.
 */

// ---------------------------------------------------------------------------
// The boxes a move is entered in
// ---------------------------------------------------------------------------

/** A box a move can be entered in: one of the item's sized layers, biggest first, with what one holds in the item's own unit. */
export type MoveLayer = { index: number; label: string; per: number }

/** The CountItem a move is entered against, its boxes, and how many layers it has in all (one value per layer is sent). */
export type MoveBoxes = { countItemId: string; layers: MoveLayer[]; size: number }

/** A loose or opened layer ("Loose (each)", "Opened", "lb") is weighed or poured, not carried as a box. */
const isLoose = (l: Layer) => /^(?:loose|opened|open|partial)\b/i.test(l.label.trim()) || canonicalizeUnit(l.label) !== null

/**
 * The boxes an item's move is entered in, from its CountItem layers: the
 * sized ones that are not loose, biggest first, `per` in the item's unit.
 * The same layers and sizes the inventory walk uses, so "5 cases" is the same
 * 360 buns here as on a shelf. Empty when there is no sized box.
 */
export function moveLayers(layers: ReadonlyArray<Layer>, unit: Pick<DisplayUnit, "per">): MoveLayer[] {
  return layers
    .map((l, index) => ({ l, index }))
    .filter(({ l }) => !l.unsized && l.per > 0 && !isLoose(l))
    .map(({ l, index }) => ({ index, label: l.label, per: l.per / unit.per }))
    .sort((a, b) => b.per - a.per)
}

/** The first of an item's CountItems that has a box to enter a move in. Null when none has. */
export function moveBoxesOf(layersBy: ReadonlyMap<string, ReadonlyArray<Layer>>, unit: Pick<DisplayUnit, "per"> | null): MoveBoxes | null {
  if (!unit) return null
  for (const [countItemId, layers] of layersBy) {
    const got = moveLayers(layers, unit)
    if (got.length > 0) return { countItemId, layers: got, size: layers.length }
  }
  return null
}

/** What was typed for a move, as stored in `StockTransfer.entered`. */
export type MoveEntered = { countItemId: string; parts: Array<{ label: string; qty: number }> }

/** Reads a stored `entered`, dropping anything malformed. Null when nothing usable is there. */
export function enteredOf(raw: unknown): MoveEntered | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null
  const o = raw as Record<string, unknown>
  if (typeof o.countItemId !== "string" || !Array.isArray(o.parts)) return null
  const parts = o.parts.flatMap((p) => {
    if (!p || typeof p !== "object") return []
    const q = p as Record<string, unknown>
    return typeof q.label === "string" && typeof q.qty === "number" && Number.isFinite(q.qty) && q.qty > 0 ? [{ label: q.label, qty: q.qty }] : []
  })
  return parts.length > 0 ? { countItemId: o.countItemId, parts } : null
}

// ---------------------------------------------------------------------------
// A move as a screen shows it
// ---------------------------------------------------------------------------

export type MoveStore = { id: string; name: string; accent: string }

/** One move of one item, as one store sees it. */
export type PlainMove = {
  id: string
  dir: "out" | "in"
  /** The store at the other end. */
  store: MoveStore
  /** In the item's unit. Null with no unit to show it in. */
  qty: number | null
  /** As it was entered: "5 cases". */
  words: string
  /** When it was put in the app (ISO), for "Tue". */
  saidAt: string
  by: string | null
  source: string
}

const LA = "America/Los_Angeles"
const dayFmt = new Intl.DateTimeFormat("en-US", { timeZone: LA, weekday: "short" })

/** "5 cases", from what was typed; the item's own unit when nothing typed is readable. */
export function moveWords(entered: unknown, qty: number, unit: DisplayUnit | null): string {
  const e = enteredOf(entered)
  if (e) return typedWords(e.parts, unit)
  return unit ? qtyWords(inUnit(qty, unit), unit) : num(qty)
}

/** "5 cases to Glendale · Tue, by Chris", or "5 cases from Hollywood · Tue, by Chris". */
export function moveLine(m: Pick<PlainMove, "dir" | "store" | "words" | "saidAt" | "by">): string {
  const day = dayFmt.format(new Date(m.saidAt))
  return `${m.words} ${m.dir === "out" ? "to" : "from"} ${m.store.name} · ${day}${m.by ? `, by ${m.by}` : ""}`
}

/** One decimal, the way every move figure is shown. */
const tenth = (n: number) => Math.round(n * 10) / 10

/**
 * Moved out and in, grouped by the store at the other end, for the sum's own
 * lines ("Moved to Glendale 360"). Rounded to one decimal from the first move
 * on, so one move and two moves read the same way.
 */
export function moveSums(moves: ReadonlyArray<Pick<PlainMove, "dir" | "store" | "qty">>): Array<{ dir: "out" | "in"; store: MoveStore; qty: number | null }> {
  const out: Array<{ dir: "out" | "in"; store: MoveStore; qty: number | null }> = []
  for (const m of moves) {
    const got = out.find((o) => o.dir === m.dir && o.store.id === m.store.id)
    if (!got) out.push({ dir: m.dir, store: m.store, qty: m.qty === null ? null : tenth(m.qty) })
    else got.qty = got.qty === null || m.qty === null ? null : tenth(got.qty + m.qty)
  }
  return out.sort((a, b) => (a.dir === b.dir ? a.store.name.localeCompare(b.store.name) : a.dir === "in" ? -1 : 1))
}

// ---------------------------------------------------------------------------
// When a move happened
// ---------------------------------------------------------------------------

/**
 * A stretch of one store, `[from, to)`: between two of its finished
 * inventories (a week), or from its last one to now (its open stretch). A move
 * at a stretch's `to` belongs to the next one, as an order or a logged loss
 * at that minute does (`movesIn`).
 */
export type Stretch = { from: Date; to: Date }

const overlapOf = (a: Stretch, b: Stretch): Stretch | null => {
  const from = Math.max(a.from.getTime(), b.from.getTime())
  const to = Math.min(a.to.getTime(), b.to.getTime())
  return to > from ? { from: new Date(from), to: new Date(to) } : null
}
const lengthOf = (s: Stretch) => s.to.getTime() - s.from.getTime()
const middle = (s: Stretch) => new Date(Math.floor((s.from.getTime() + s.to.getTime()) / 2))

/**
 * A store's stretches, oldest first, from its finished inventories' flow
 * marks (oldest first, `PlainCount.flowAt`): one week between each two, then
 * the open stretch from the last to `now`. None without an inventory.
 */
export function storeStretches(marks: ReadonlyArray<Date>, now: Date): Stretch[] {
  const out: Stretch[] = marks.slice(1).map((to, i) => ({ from: marks[i], to }))
  const last = marks.at(-1)
  if (last && now.getTime() > last.getTime()) out.push({ from: last, to: now })
  return out
}

/** When a move is put, and whether the receiving store's figures take it in. */
export type Placed = { at: Date; lands: boolean }

/**
 * Where a move carried in the sending store's stretch `sender` is put. Nobody
 * says the hour, so it goes in the receiving store's stretch (`receiver`, its
 * weeks AND its open stretch, `storeStretches`) that overlaps `sender` the
 * most, at the middle of that overlap: inside both. On a tie the older
 * stretch wins. With no overlap (the receiving store has no inventory, or none
 * around then) it is the middle of `sender`, and `lands` is false: the
 * receiving store's figures never see it, and the screen says so.
 */
export function placeMove(sender: Stretch, receiver: ReadonlyArray<Stretch>): Placed {
  let best: Stretch | null = null
  for (const r of receiver) {
    const lap = overlapOf(sender, r)
    if (lap && (!best || lengthOf(lap) > lengthOf(best))) best = lap
  }
  return best ? { at: middle(best), lands: true } : { at: middle(sender), lands: false }
}

/**
 * When a move happened, as the sheet asks it:
 *  - "since": since the sending store's last inventory. Put at `now`, in both
 *    stores' open stretches: the next week either store closes takes it in,
 *    and on hand and To order see it at once. The finished weeks, which
 *    already counted that stock on the shelf, are left alone.
 *  - "week": the week on screen. "before": the week before it.
 */
export type MoveWhen = "since" | "week" | "before"

/**
 * Where a move goes (`placeMove`), from both stores' flow marks, oldest first.
 * `end` is the index in `sender` of the closing inventory of the week on
 * screen. Null when the week asked for does not exist. The sheet runs this
 * for its note and the server for the time it saves, on the same marks.
 */
export function planMove(o: { when: MoveWhen; sender: ReadonlyArray<Date>; end: number; receiver: ReadonlyArray<Date>; now: Date }): Placed | null {
  if (o.when === "since") return { at: o.now, lands: o.receiver.length > 0 }
  const close = o.when === "week" ? o.end : o.end - 1
  if (close < 1 || close >= o.sender.length) return null
  return placeMove({ from: o.sender[close - 1], to: o.sender[close] }, storeStretches(o.receiver, o.now))
}

/**
 * The line under the sheet's button: where the move will show, honestly.
 * `toHasInventory`: the receiving store has finished at least one inventory.
 */
export function moveNote(o: { when: MoveWhen; lands: boolean; from: string; to: string; toHasInventory: boolean }): string {
  if (o.lands && o.when === "since") {
    return `It goes in the next week each store finishes: moved out at ${o.from}, came from ${o.from} at ${o.to}. On hand and To order take it in now.`
  }
  if (o.lands) return `It shows as moved at ${o.from} and as came from ${o.from} at ${o.to}, so neither reads it as missing.`
  if (!o.toHasInventory) return `It shows as moved at ${o.from}. ${o.to} has no inventory yet, so its first one will find this on the shelf.`
  return `It shows as moved at ${o.from}. ${o.to}'s first inventory came after that week, so it found this on the shelf.`
}

// ---------------------------------------------------------------------------
// "Did this move?"
// ---------------------------------------------------------------------------

/**
 * The other store's extra must be at least this share of this store's
 * missing for the two to look like one move: 360 extra against 400 missing
 * is one, 50 extra against 400 missing is not.
 */
export const HINT_EXTRA_SHARE = 0.5
/** Both the missing and the extra must be at least this many of the item's smallest box: a move is boxes, never a few loose buns. */
export const HINT_MIN_BOXES = 1
/** At most this many questions at the top of a store's screen. */
export const HINTS_PER_STORE = 3

/** One store's latest week, as the hint reads it. */
export type HintWeek = {
  store: MoveStore
  /** The week's closing inventory: what a "Yes" names as the week it is for. */
  countId: string
  /** The week, cut where its inventories are cut (`flowAt`). */
  from: Date
  to: Date
  /** The inventory week its closing inventory is filed in: the Monday it starts ("2026-12-07"). */
  weekKey: string
  rows: ReadonlyArray<{
    id: string
    name: string
    rawName: string
    hasPhoto: boolean
    unit: DisplayUnit | null
    figs: Pick<PlainFigures, "tag" | "missing" | "extra" | "dollars">
    moves: ReadonlyArray<Pick<PlainMove, "dir" | "store">>
    boxes: MoveBoxes | null
  }>
}

export type MoveHint = {
  /** `from|to|ingredient|weekKey`: what a "No" is kept under. */
  key: string
  ingredientId: string
  name: string
  rawName: string
  hasPhoto: boolean
  from: MoveStore
  to: MoveStore
  /** Missing at `from`; the extra at `to` not already offered to another store's question; in the item's unit. */
  missing: number
  extra: number
  unit: DisplayUnit
  /** What "Yes" records: so many of one box. */
  suggest: { countItemId: string; values: number[]; words: string; qty: number }
  /** When the move is put if the answer is Yes (ISO): inside both stores' weeks, by `placeMove`. */
  at: string
  /** The sending store's week's closing inventory: the server checks `at` against that week. */
  weekId: string
  weekKey: string
}

export const hintKey = (fromStoreId: string, toStoreId: string, ingredientId: string, weekKey: string) =>
  `${fromStoreId}|${toStoreId}|${ingredientId}|${weekKey}`

/**
 * Where a Yes would put the move between `a`'s week and `b`'s, by the same
 * rule a move entered by hand follows (`placeMove`): `b`'s candidates are
 * everything before its latest week (as one stretch: none of the weeks in it
 * can overlap more than all of them), its latest week, and its open stretch
 * after it. The question is only asked when that puts the move in `b`'s
 * latest week, the one whose extra it is about. Null otherwise.
 */
function hintPlace(a: HintWeek, b: HintWeek, now: Date): Date | null {
  const placed = placeMove(a, [{ from: new Date(0), to: b.from }, { from: b.from, to: b.to }, { from: b.to, to: now }])
  return placed.lands && placed.at >= b.from && placed.at < b.to ? placed.at : null
}

/**
 * "Did this move?": for each pair of stores whose latest weeks overlap, an
 * item missing a lot at one (the existing rule, after any move already
 * entered) and with unexplained extra at the other of a similar size:
 *
 *  - the extra is at least `HINT_EXTRA_SHARE` of the missing;
 *  - both are at least `HINT_MIN_BOXES` of the item's smallest box;
 *  - the suggested amount is the smaller of the two, rounded down to whole
 *    boxes of the biggest box that makes at least one, else the next box;
 *  - not when a move of that item between those two stores is already in
 *    either week, nor when the question was answered No (`dismissed`, keys
 *    from `hintKey`);
 *  - only when a Yes would land in the receiving store's latest week
 *    (`hintPlace`), so the move explains the extra it was asked about.
 *
 * One question per item and sending store: the receiving store with the most
 * extra left. A receiving store's extra is offered once: the sending stores
 * are taken biggest missing dollars first, and what one question suggests is
 * taken off that store's extra before the next one looks. A store's screen
 * shows the first `HINTS_PER_STORE` it is part of (`hintsFor`).
 */
export function moveHints(input: { weeks: ReadonlyArray<HintWeek>; dismissed: ReadonlySet<string>; now?: Date }): MoveHint[] {
  const now = input.now ?? new Date()
  const asks = input.weeks
    .flatMap((a) => a.rows.map((row) => ({ a, row, dollars: row.figs.dollars ?? 0 })))
    .sort((x, y) => y.dollars - x.dollars || x.row.name.localeCompare(y.row.name) || x.a.store.name.localeCompare(y.a.store.name))
  /** `store|item` → the extra not yet offered to a question. */
  const left = new Map<string, number>()
  const out: MoveHint[] = []
  for (const { a, row } of asks) {
    const unit = row.unit
    if (!unit || !row.boxes || row.figs.tag !== "missing" || row.figs.missing === null || !(row.figs.missing > 0)) continue
    const smallest = Math.min(...row.boxes.layers.map((l) => l.per))
    const missing = row.figs.missing
    if (missing < smallest * HINT_MIN_BOXES) continue
    let best: { b: HintWeek; extra: number; at: Date } | null = null
    for (const b of input.weeks) {
      if (b.store.id === a.store.id) continue
      const other = b.rows.find((r) => r.id === row.id)
      const given = other?.figs.extra ?? null
      if (given === null) continue
      const extra = left.get(`${b.store.id}|${row.id}`) ?? given
      if (extra < smallest * HINT_MIN_BOXES || extra < missing * HINT_EXTRA_SHARE) continue
      const moved =
        row.moves.some((m) => m.store.id === b.store.id) || (other?.moves ?? []).some((m) => m.store.id === a.store.id)
      if (moved || input.dismissed.has(hintKey(a.store.id, b.store.id, row.id, a.weekKey))) continue
      const at = hintPlace(a, b, now)
      if (!at) continue
      if (!best || extra > best.extra) best = { b, extra, at }
    }
    if (!best) continue
    const q = Math.min(missing, best.extra)
    const layer = row.boxes.layers.find((l) => Math.floor(q / l.per + 1e-9) >= 1)
    if (!layer) continue
    const n = Math.floor(q / layer.per + 1e-9)
    left.set(`${best.b.store.id}|${row.id}`, best.extra - n * layer.per)
    const values = Array.from({ length: row.boxes.size }, (_, i) => (i === layer.index ? n : 0))
    out.push({
      key: hintKey(a.store.id, best.b.store.id, row.id, a.weekKey),
      ingredientId: row.id,
      name: row.name,
      rawName: row.rawName,
      hasPhoto: row.hasPhoto,
      from: a.store,
      to: best.b.store,
      missing,
      extra: best.extra,
      unit,
      suggest: { countItemId: row.boxes.countItemId, values, words: typedWords([{ label: layer.label, qty: n }], unit), qty: inUnit(n * layer.per * unit.per, unit) },
      at: best.at.toISOString(),
      weekId: a.countId,
      weekKey: a.weekKey,
    })
  }
  return out
}

/** The questions a store's screen asks: the ones it is part of, sending or receiving, at most `HINTS_PER_STORE`. */
export function hintsFor(hints: ReadonlyArray<MoveHint>, storeId: string): MoveHint[] {
  return hints.filter((h) => h.from.id === storeId || h.to.id === storeId).slice(0, HINTS_PER_STORE)
}

/** "Potato rolls look like they went to Glendale". */
export function hintTitle(h: Pick<MoveHint, "name" | "to">): string {
  return `${h.name} look like they went to ${h.to.name}`
}

/** "That is about 5 cases. Did Hollywood send potato rolls to Glendale this week?" */
export function hintAsk(h: Pick<MoveHint, "name" | "from" | "to" | "suggest">): string {
  return `That is about ${h.suggest.words}. Did ${h.from.name} send ${h.name.toLowerCase()} to ${h.to.name} this week?`
}

/** "House sauce: Van Nuys is missing 3 bags, Hollywood has 3 extra." */
export function hintEmailWords(h: Pick<MoveHint, "name" | "from" | "to" | "missing" | "extra" | "unit">): string {
  return `${h.name}: ${h.from.name} is missing ${qtyWords(h.missing, h.unit)}, ${h.to.name} has ${num(h.extra)} extra.`
}
