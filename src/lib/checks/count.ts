import { prisma } from "@/lib/prisma"
import { countItems } from "@/lib/counter/adapters/count"
import { STALE_OPEN_DAYS } from "@/lib/inventory/count-core"
import { areaLabel, layersFor, valuesFit } from "@/lib/counter/count-layers"
import { plainName } from "@/lib/counter/plain-names"
import { readCrewPass } from "./crew-session"
import { shortName } from "./data"
import type { CrewStore } from "./crew"

/**
 * The inventory count a crew member does with their PIN, at
 * `/checks/<code>/count`. The owner switches a person on (`canCount`); that
 * person's PIN then buys a crew pass of kind `COUNT_PASS_KIND` for this store,
 * and the count routes accept that pass and nothing else.
 *
 * The count is blind: what goes to the phone is the item, its picture and the
 * boxes to fill in. No expected amount, no last count, no cost and no totals
 * in recipe units, so there is no number to copy.
 */
export const COUNT_PASS_KIND = "inventory-count"

export type CountCrew = { id: string; name: string; firstName: string }

/** The person a pass names, if it is a count pass for this store and they may still count. */
export async function countCrewFromPass(store: CrewStore, token: string): Promise<CountCrew | null> {
  const pass = readCrewPass(token)
  if (!pass || pass.storeId !== store.id || pass.kind !== COUNT_PASS_KIND) return null
  const crew = await prisma.crewMember.findFirst({
    where: { id: pass.crewMemberId, storeId: store.id, active: true, canCount: true, store: { accountId: store.accountId } },
    select: { id: true, firstName: true, lastName: true },
  })
  if (!crew) return null
  return { id: crew.id, name: shortName(crew.firstName, crew.lastName), firstName: crew.firstName }
}

/** Which picture stands for an item, by its invoice name. First match wins. */
const PHOTOS: Array<[RegExp, string]> = [
  [/ground beef/i, "beef"],
  [/potato roll/i, "rolls"],
  [/potato fry|\bfries\b/i, "frozenfries"],
  [/sauce cup/i, "saucecup"],
  [/american cheese/i, "cheese"],
  [/pickle chip/i, "pickles"],
  [/\bonion\b/i, "onion"],
  [/\btomato/i, "tomato"],
  [/\blettuce\b/i, "lettuce"],
  [/soft serve/i, "softserve"],
  [/\bbutter\b/i, "butter"],
  [/shortening|fry oil/i, "oil"],
  [/coke mexican/i, "coke"],
  [/fanta mexican/i, "fanta"],
  [/sprite mexican/i, "sprite"],
  [/\bcup pet\b|20 oz c&d/i, "cups"],
  [/paper patty/i, "paper"],
]

/**
 * What the item is called on the phone, where `plainName` leaves two items
 * reading alike ("Ground beef" twice, for regular and halal) or still reading
 * like an invoice line. First match wins; anything else is `plainName`.
 */
const NAMES: Array<[RegExp, string]> = [
  [/ground beef.*halal|halal.*ground beef/i, "Halal ground beef"],
  [/ground beef/i, "Ground beef"],
  [/american cheese/i, "American cheese"],
  [/peppers whole yellow/i, "Yellow peppers"],
  [/pickle chip/i, "Pickle chips"],
  [/sauce cup/i, "House sauce cups"],
  [/syrup coca cola classic/i, "Coke syrup"],
  [/syrup diet coca cola/i, "Diet Coke syrup"],
  [/syrup coca cola zero/i, "Coke Zero syrup"],
  [/syrup sprite/i, "Sprite syrup"],
  [/syrup orange fanta/i, "Fanta syrup"],
  [/syrup pibb/i, "Pibb syrup"],
  [/syrup hi-c/i, "Hi-C fruit punch syrup"],
  [/syrup lemonade/i, "Lemonade syrup"],
  [/foam hinged white 9x6/i, "Foam box, 9 x 6"],
  [/paper patty/i, "Patty paper"],
]

export function countName(ingredientName: string): string {
  return NAMES.find(([re]) => re.test(ingredientName))?.[1] ?? plainName(ingredientName)
}

export function countPhoto(ingredientName: string): string | null {
  const hit = PHOTOS.find(([re]) => re.test(ingredientName))
  return hit ? `/count-photos/${hit[1]}.jpg` : null
}

export type CrewCountBox = {
  label: string
  /** "9 Bags" when this box holds a smaller one on the list; null otherwise. */
  holds: string | null
  /** Counted by how full it is: ¼, ½, ¾. */
  quarters: boolean
}

export type CrewCountItem = {
  id: string
  name: string
  area: string
  areaLabel: string
  photo: string | null
  boxes: CrewCountBox[]
  /** What is already saved for this item on the open count. */
  values: number[] | null
}

export type CrewCountView = {
  storeName: string
  countId: string | null
  items: CrewCountItem[]
}

const DAY_MS = 86_400_000
const fmt = (n: number) => String(Math.round(n * 100) / 100)

/** The blind count list for a store, with whatever is already saved on its open count. */
export async function loadCrewCount(store: CrewStore): Promise<CrewCountView> {
  const cutoff = new Date(Date.now() - STALE_OPEN_DAYS * DAY_MS)
  const [items, open] = await Promise.all([
    countItems(store.accountId),
    prisma.stockCount.findFirst({
      where: { storeId: store.id, store: { accountId: store.accountId }, status: "IN_PROGRESS", startedAt: { gte: cutoff } },
      orderBy: { startedAt: "desc" },
      select: { id: true, lines: { select: { breakdown: true } } },
    }),
  ])
  const typed = new Map<string, number[]>()
  for (const line of open?.lines ?? []) {
    const b = line.breakdown
    if (!b || typeof b !== "object" || Array.isArray(b)) continue
    for (const [itemId, vals] of Object.entries(b as Record<string, unknown>)) {
      if (Array.isArray(vals)) typed.set(itemId, vals.map((n) => (typeof n === "number" ? n : 0)))
    }
  }
  return {
    storeName: store.name,
    countId: open?.id ?? null,
    items: items.flatMap((it): CrewCountItem[] => {
      const unit = it.canonicalIngredient.recipeUnit
      if (!unit) return []
      const layers = layersFor(it.layers, unit)
      const labels = new Set(layers.map((l) => l.label.trim().toLowerCase()))
      const values = typed.get(it.id)
      return [{
        id: it.id,
        name: countName(it.canonicalIngredient.name),
        area: it.area,
        areaLabel: areaLabel(it.area),
        photo: countPhoto(it.canonicalIngredient.name),
        boxes: layers.map((l) => ({
          label: l.label,
          holds: !l.unsized && labels.has(l.of.trim().toLowerCase()) ? `${fmt(l.qty)} ${l.of}` : null,
          quarters: Boolean(l.quarters),
        })),
        values: valuesFit(layers, values) ? values : null,
      }]
    }),
  }
}
