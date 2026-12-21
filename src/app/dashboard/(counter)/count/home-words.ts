import type { HomeCard } from "@/lib/counter/adapters/inventory-plain"
import type { Tally } from "@/lib/counter/inventory-plain"

/**
 * The home's Made Plain head, from the store cards it already has (no read of
 * its own): which stores add up, which is missing the most and what leads it,
 * and the all-stores totals. Each store's figures are its own latest finished
 * week, the same ones its card and its own screen show.
 */

const WORDS = ["No", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten"]
const say = (n: number) => WORDS[n] ?? String(n)
const listed = (t: Tally) => t.ok + t.missing + t.over + t.cant

/**
 * A week's missing dollars for a headline. `allMissingDollars` is null both
 * when no item has a price and when no priced item went missing, so null alone
 * cannot be printed as "no price yet": a week where nothing is missing a lot
 * and something was worked out is $0. Null only when it really cannot be said.
 */
export function missingDollars(t: Tally): number | null {
  if (t.allMissingDollars !== null) return t.allMissingDollars
  return t.missing === 0 && t.ok + t.over > 0 ? 0 : null
}

/** A store's week in a word: missing a lot, then over-ordered, then nothing worked out yet, else it adds up. */
export function weekStatus(t: Tally): { tone: "bad" | "warn" | "wait" | "good"; label: string } {
  if (t.missing > 0) return { tone: "bad", label: `${t.missing} missing a lot` }
  if (t.over > 0) return { tone: "warn", label: `${t.over} over-ordered` }
  if (t.ok === 0) return { tone: "wait", label: "Can't tell yet" }
  return { tone: "good", label: "Adds up" }
}

export type HomeHead = {
  /** "Two of three stores add up on their latest week." */
  lead: string
  /** "Hollywood is missing the most", or null when no store is missing a lot. */
  worst: string | null
  /** ", led by Burger buns.", or "." */
  tail: string
  /** "Week of Dec 7 to Dec 13." when every store's latest week is the same one; null otherwise. */
  week: string | null
  /** Σ of each store's missing dollars; null when no store has a priced item missing. */
  dollars: number | null
  /** Stores whose dollars are not in that sum: no finished week yet, or no price. */
  unpriced: string[]
  ok: number
  of: number
  /** Stores with a finished week. */
  stores: number
}

export function homeHead(cards: ReadonlyArray<HomeCard>): HomeHead {
  const done = cards.filter((c) => c.week)
  const weekOf = (c: HomeCard) => c.week!
  const adds = done.filter((c) => weekOf(c).tally.missing === 0 && weekOf(c).tally.ok + weekOf(c).tally.over > 0)
  const lead =
    done.length === 0
      ? "No store has a finished week yet."
      : done.length === 1
        ? adds.length === 1 ? `${done[0].store.name} adds up on its latest week` : `${done[0].store.name} does not add up on its latest week`
        : adds.length === done.length
          ? `Every store adds up on its latest week`
          : `${adds.length === 0 ? "None" : say(adds.length)} of ${say(done.length).toLowerCase()} stores add up on their latest week`
  const missing = done
    .filter((c) => weekOf(c).tally.missing > 0)
    .sort((a, b) => weekOf(b).tally.missing - weekOf(a).tally.missing || (weekOf(b).tally.missingALotDollars ?? 0) - (weekOf(a).tally.missingALotDollars ?? 0))
  const n = missing[0] ? weekOf(missing[0]).tally.missing : 0
  const worst = missing.length === 0 ? null : done.length === 1 ? `${n} ${n === 1 ? "item is" : "items are"} missing a lot` : `${missing[0].store.name} is missing the most`
  const leader = worst ? weekOf(missing[0]).look.find((l) => l.tag === "missing") : undefined
  const tail = done.length === 0 ? "" : worst ? (leader ? `, led by ${leader.name}.` : ".") : "."
  const labels = new Set(done.map((c) => weekOf(c).label))
  const priced = done.filter((c) => missingDollars(weekOf(c).tally) !== null)
  return {
    lead: done.length === 0 ? lead : `${lead}${worst ? ". " : ""}`,
    worst,
    tail,
    week: done.length > 0 && labels.size === 1 && done.length === cards.length ? `Week of ${[...labels][0]}.` : done.length > 0 ? "Each store's latest finished week." : null,
    dollars: priced.length > 0 ? priced.reduce((t, c) => t + (missingDollars(weekOf(c).tally) ?? 0), 0) : null,
    unpriced: cards.filter((c) => !c.week || missingDollars(c.week.tally) === null).map((c) => c.store.name),
    ok: done.reduce((t, c) => t + weekOf(c).tally.ok, 0),
    of: done.reduce((t, c) => t + listed(weekOf(c).tally), 0),
    stores: done.length,
  }
}

/** "1 of 4" items that add up on a store's latest week. */
export function addsUpOf(t: Tally): string {
  return `${t.ok} of ${listed(t)}`
}
