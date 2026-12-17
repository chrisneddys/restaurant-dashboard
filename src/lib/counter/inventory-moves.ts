import type { Layer } from "@/lib/counter/count-layers"
import { canonicalizeUnit } from "@/lib/unit-conversion"
import { inUnit, num, qtyWords, typedWords, type DisplayUnit, type PlainFigures } from "@/lib/counter/inventory-plain"

/**
 * Moves between stores, made plain (owner's ask, 2026-12-17: "should also be
 * represented in the figures so they can see what and how much got moved").
 * Pure, beside `inventory-plain.ts`: how a move is shown, when a move entered
 * as "this week" or "last week" happened, and the "Did this move?" question.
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

/** Moved out and in, grouped by the store at the other end, for the sum's own lines ("Moved to Glendale 360"). */
export function moveSums(moves: ReadonlyArray<Pick<PlainMove, "dir" | "store" | "qty">>): Array<{ dir: "out" | "in"; store: MoveStore; qty: number | null }> {
  const out: Array<{ dir: "out" | "in"; store: MoveStore; qty: number | null }> = []
  for (const m of moves) {
    const got = out.find((o) => o.dir === m.dir && o.store.id === m.store.id)
    if (!got) out.push({ dir: m.dir, store: m.store, qty: m.qty })
    else got.qty = got.qty === null || m.qty === null ? null : Math.round((got.qty + m.qty) * 10) / 10
  }
  return out.sort((a, b) => (a.dir === b.dir ? a.store.name.localeCompare(b.store.name) : a.dir === "in" ? -1 : 1))
}

// ---------------------------------------------------------------------------
// When a move happened
// ---------------------------------------------------------------------------

/** A stretch between two finished inventories of a store, `[from, to)`. */
export type Stretch = { from: Date; to: Date }

const overlapOf = (a: Stretch, b: Stretch): Stretch | null => {
  const from = Math.max(a.from.getTime(), b.from.getTime())
  const to = Math.min(a.to.getTime(), b.to.getTime())
  return to > from ? { from: new Date(from), to: new Date(to) } : null
}
const middle = (s: Stretch) => new Date(Math.floor((s.from.getTime() + s.to.getTime()) / 2))

/**
 * When a move entered as "this week" or "last week" happened. Nobody says the
 * hour, so it is put where it counts in the right week at both stores: the
 * middle of the part of the sending store's week (`stretch`) that the
 * receiving store's week overlaps most (`other`, its stretches). With no
 * overlap, the middle of the sending store's week. Always inside `stretch`.
 */
export function moveWhen(stretch: Stretch, other: ReadonlyArray<Stretch>): Date {
  let best: Stretch | null = null
  for (const o of other) {
    const lap = overlapOf(stretch, o)
    if (lap && (!best || lap.to.getTime() - lap.from.getTime() > best.to.getTime() - best.from.getTime())) best = lap
  }
  return middle(best ?? stretch)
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
  /** Missing at `from`, extra at `to`, in the item's unit. */
  missing: number
  extra: number
  unit: DisplayUnit
  /** What "Yes" records: so many of one box. */
  suggest: { countItemId: string; values: number[]; words: string; qty: number }
  /** When the move is put if the answer is Yes (ISO): inside both stores' weeks. */
  at: string
  weekKey: string
}

export const hintKey = (fromStoreId: string, toStoreId: string, ingredientId: string, weekKey: string) =>
  `${fromStoreId}|${toStoreId}|${ingredientId}|${weekKey}`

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
 *    from `hintKey`).
 *
 * One question per item and sending store: the receiving store with the most
 * extra. Biggest missing dollars first. A store's screen shows the first
 * `HINTS_PER_STORE` it is part of (`hintsFor`).
 */
export function moveHints(input: { weeks: ReadonlyArray<HintWeek>; dismissed: ReadonlySet<string> }): MoveHint[] {
  const out: Array<MoveHint & { dollars: number }> = []
  for (const a of input.weeks) {
    for (const row of a.rows) {
      const unit = row.unit
      if (!unit || !row.boxes || row.figs.tag !== "missing" || row.figs.missing === null || !(row.figs.missing > 0)) continue
      const smallest = Math.min(...row.boxes.layers.map((l) => l.per))
      const missing = row.figs.missing
      if (missing < smallest * HINT_MIN_BOXES) continue
      let best: { b: HintWeek; extra: number; lap: Stretch } | null = null
      for (const b of input.weeks) {
        if (b.store.id === a.store.id) continue
        const lap = overlapOf(a, b)
        if (!lap) continue
        const other = b.rows.find((r) => r.id === row.id)
        const extra = other?.figs.extra ?? null
        if (extra === null || extra < smallest * HINT_MIN_BOXES || extra < missing * HINT_EXTRA_SHARE) continue
        const moved =
          row.moves.some((m) => m.store.id === b.store.id) || (other?.moves ?? []).some((m) => m.store.id === a.store.id)
        if (moved || input.dismissed.has(hintKey(a.store.id, b.store.id, row.id, a.weekKey))) continue
        if (!best || extra > best.extra) best = { b, extra, lap }
      }
      if (!best) continue
      const q = Math.min(missing, best.extra)
      const layer = row.boxes.layers.find((l) => Math.floor(q / l.per + 1e-9) >= 1)
      if (!layer) continue
      const n = Math.floor(q / layer.per + 1e-9)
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
        at: middle(best.lap).toISOString(),
        weekKey: a.weekKey,
        dollars: row.figs.dollars ?? 0,
      })
    }
  }
  return out
    .sort((x, y) => y.dollars - x.dollars || x.name.localeCompare(y.name))
    .map(({ dollars: _d, ...h }) => h)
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
