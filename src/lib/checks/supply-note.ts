import { prisma } from "@/lib/prisma"
import type { Prisma } from "@/generated/prisma/client"
import { bustTags } from "@/lib/cache/cached"
import { alertsCacheTag } from "@/lib/alerts/cache-tag"
import { plainName } from "@/lib/counter/plain-names"
import { loadNotBuying } from "@/lib/inventory/not-buying"
import { logger } from "@/lib/logger"
import type { CrewStore } from "./crew"
import { shortStoreName } from "./names"
import { readSupplies, type SupplyFound } from "./supply-read"
import { levelSeverity, otherKey, otherName, readSupplyMeta, supplyTitle, type SupplyMeta } from "./supply-words"
import { CHECK_LABEL, dayLabel, dayToDb, type CheckKindName } from "./time"

/** Messages remembered per alert. */
const KEEP_SOURCES = 20

export type CrewWords = {
  store: CrewStore
  crewName: string
  text: string
  /** The task the words are about, when they are about one. */
  task?: string | null
  kind: CheckKindName
  /** The check's business day, "YYYY-MM-DD": a Night check past midnight is still the day it opened. */
  day: string
  /** One message, read once: "mark:<id>". */
  sourceId: string
}

type Thing = { key: string; ingredientId: string | null; name: string }

/**
 * Reads what a crew member wrote and, when they say something is out, missing
 * or running low, puts it on the dashboard: one open alert per store and
 * thing, updated when someone says it again.
 *
 * Run it with `after()`, once the message is saved: it never throws, and crew
 * never wait on it. The message itself is already in front of the owner, so a
 * failed read loses the flag and not the words.
 */
export async function noteSupplyFromCrew(w: CrewWords, now = new Date()): Promise<void> {
  try {
    const text = w.text.trim()
    if (text.length < 3) return
    const prefix = `CREW_SUPPLY:${w.store.id}:`
    const [items, open, notBuying] = await Promise.all([
      prisma.countItem.findMany({
        where: { accountId: w.store.accountId, active: true, canonicalIngredient: { accountId: w.store.accountId } },
        orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
        select: { canonicalIngredientId: true, canonicalIngredient: { select: { name: true } } },
      }),
      prisma.alert.findMany({
        where: { storeId: w.store.id, store: { accountId: w.store.accountId }, status: "OPEN", dedupeKey: { startsWith: prefix } },
        select: { id: true, dedupeKey: true, metadata: true },
      }),
      loadNotBuying({ accountId: w.store.accountId, storeIds: [w.store.id] }),
    ])

    // The list, then the things off it that are already flagged here, so
    // "still no soap" lands on the soap that is there.
    const things: Thing[] = []
    const seen = new Set<string>()
    const add = (t: Thing) => {
      if (seen.has(t.key)) return
      seen.add(t.key)
      things.push(t)
    }
    for (const i of items) {
      add({ key: i.canonicalIngredientId, ingredientId: i.canonicalIngredientId, name: plainName(i.canonicalIngredient.name) })
    }
    const openBy = new Map(open.map((a) => [keyOf(a.dedupeKey, prefix), { id: a.id, meta: readSupplyMeta(a.metadata) }]))
    for (const [key, a] of openBy) if (key.startsWith("other-") && a.meta) add({ key, ingredientId: null, name: a.meta.name })

    const found = await readSupplies({ text, task: w.task ?? null, items: things.map((t) => t.name), storeId: w.store.id })
    if (!found || found.length === 0) return

    const { day } = w
    let wrote = false
    for (const [key, { thing, f }] of byThing(found, things)) {
      // The owner stopped buying it, so being out of it is not news (#582).
      if (thing.ingredientId !== null && notBuying(w.store.id, thing.ingredientId)) continue
      const was = openBy.get(key)
      if (was?.meta?.sources.includes(w.sourceId)) continue
      await save({ w, thing, f, key: `${prefix}${key}:${day}`, day, now, was: was ?? null })
      wrote = true
    }
    // The count beside Needs you, now rather than a minute later.
    if (wrote) await bustTags([alertsCacheTag(w.store.accountId)])
  } catch (err) {
    logger.error("[checks.supplies] reading a crew message failed", err)
  }
}

/** `CREW_SUPPLY:<store>:<thing>:<day>` back to the thing. */
const keyOf = (dedupeKey: string, prefix: string) => dedupeKey.slice(prefix.length, dedupeKey.lastIndexOf(":"))

/** One line per thing: said twice in a message, the first counts. */
function byThing(found: SupplyFound[], things: Thing[]): Map<string, { thing: Thing; f: SupplyFound }> {
  const out = new Map<string, { thing: Thing; f: SupplyFound }>()
  for (const f of found) {
    let thing: Thing
    if (f.index !== null) thing = things[f.index]
    else {
      const name = otherName(f.name)
      const slug = otherKey(name)
      if (!slug) continue
      // The model gave a name that is on the list after all.
      thing = things.find((t) => otherKey(t.name) === slug) ?? { key: `other-${slug}`, ingredientId: null, name }
    }
    if (!out.has(thing.key)) out.set(thing.key, { thing, f })
  }
  return out
}

async function save(o: {
  w: CrewWords
  thing: Thing
  f: SupplyFound
  key: string
  day: string
  now: Date
  was: { id: string; meta: SupplyMeta | null } | null
}): Promise<void> {
  const { w, thing, f } = o
  const meta = (sources: string[]): SupplyMeta => ({
    kind: "crew-supply",
    name: thing.name,
    level: f.level,
    by: w.crewName,
    quote: f.quote,
    at: o.now.toISOString(),
    sources: [...sources, w.sourceId].slice(-KEEP_SOURCES),
  })
  const data = (sources: string[]) => ({
    severity: levelSeverity(f.level),
    title: supplyTitle(thing.name, f.level, shortStoreName(w.store.name)),
    body: `${w.crewName} wrote “${f.quote}” on the ${CHECK_LABEL[w.kind].en} check, ${dayLabel(o.day)}.`,
    metadata: meta(sources) satisfies Prisma.InputJsonObject,
    occurredOn: dayToDb(o.day),
    detectedAt: o.now,
  })
  /** The day moves with it, so closing it today keeps it closed today however old it was. */
  const again = (id: string, sources: string[], from: "OPEN" | "closed") =>
    prisma.alert.updateMany({
      where: { id, store: { accountId: w.store.accountId }, status: from === "OPEN" ? "OPEN" : { not: "OPEN" } },
      data: { ...data(sources), dedupeKey: o.key, ...(from === "OPEN" ? {} : { status: "OPEN" as const, explanation: null, acknowledgedAt: null }) },
    })
  /** The owner closed it. They know, so the same news stays closed; "low" that has become "out" is new. */
  const reopenIfWorse = async (id: string, before: SupplyMeta | null) => {
    if (before?.level === "low" && f.level !== "low") await again(id, before.sources, "closed")
  }

  if (o.was) {
    const { count } = await again(o.was.id, o.was.meta?.sources ?? [], "OPEN")
    // Closed while the message was being read.
    if (count === 0) await reopenIfWorse(o.was.id, o.was.meta)
    return
  }
  const made = await prisma.alert.createMany({
    data: [{
      storeId: w.store.id,
      source: "STORE_CHECK",
      target: "INGREDIENT",
      targetId: thing.ingredientId,
      dedupeKey: o.key,
      ...data([]),
    }],
    skipDuplicates: true,
  })
  if (made.count > 0) return
  // Already flagged today and closed since.
  const closed = await prisma.alert.findUnique({ where: { dedupeKey: o.key }, select: { id: true, metadata: true } })
  if (closed) await reopenIfWorse(closed.id, readSupplyMeta(closed.metadata))
}
