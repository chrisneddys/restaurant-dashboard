import { prisma } from "@/lib/prisma"
import { shortStoreName } from "@/lib/checks/names"
import { count, money, plural } from "@/lib/counter/format"
import { loadShownUnits } from "@/lib/counter/adapters/shown-units"
import { priceWords } from "@/lib/counter/shown-unit"
import { invoiceHref, itemHref, orderHref, personHref, recipeHref, vendorHref } from "@/lib/counter/links"
import { DISH_DAYS, recentDishHref } from "@/lib/counter/dish-link"
import { plainName } from "@/lib/counter/plain-names"
import { businessQueryDate } from "@/lib/counter/business-date"
import { normalizeVendorName, vendorMatchKey } from "@/lib/vendor-normalize"

/**
 * Search: the exact record behind a few typed letters. Every row is one thing
 * and opens that thing, never the list it is in. Bounded reads side by side,
 * each inside the account; nothing is worked out beyond what the row shows.
 */

export type FoundRow = { key: string; title: string; sub: string; end: string; href: string }
export type FoundGroup = { title: string; rows: FoundRow[] }

/** Fewer letters than this match half the account. */
export const FIND_MIN = 2
const FIND_MAX = 60
const VENDORS = 3
const ROWS = 5
/** A dish is something the registers sold in this many days. */

const day = (d: Date | null) =>
  d === null ? "No date" : d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" })

/** What is searched for: one space between words, a leading "#" off, and short enough to be a name. */
export const cleanQuery = (raw: string): string => raw.replace(/\s+/g, " ").trim().replace(/^#/, "").slice(0, FIND_MAX)

/** The ones whose name on screen starts with the words first, then the rest, by name. */
function named<T>(rows: T[], q: string, names: (row: T) => string[]): T[] {
  const want = q.toLowerCase()
  const at = (row: T) => {
    const hits = names(row).map((n) => n.toLowerCase().indexOf(want)).filter((i) => i >= 0)
    return hits.length === 0 ? null : Math.min(...hits) === 0 ? 0 : 1
  }
  return rows
    .map((row) => ({ row, at: at(row), name: names(row)[0] }))
    .filter((x) => x.at !== null)
    .sort((a, b) => a.at! - b.at! || a.name.localeCompare(b.name))
    .slice(0, ROWS)
    .map((x) => x.row)
}

export async function findRecords(accountId: string, raw: string): Promise<FoundGroup[]> {
  const q = cleanQuery(raw)
  if (q.length < FIND_MIN) return []
  const has = { contains: q, mode: "insensitive" as const }
  const [first, ...rest] = q.split(" ")
  // A ticket is looked up by its printed code, which always carries a digit or is all capitals and digits.
  const ticket = q.length >= 4 && /\d/.test(q) && /^[\w-]+$/.test(q)

  const [vendors, invoices, ingredients, dishes, recipes, people, orders, unitOf] = await Promise.all([
    prisma.invoice.groupBy({
      by: ["vendorName"],
      where: { accountId, vendorName: has, status: { not: "REJECTED" } },
      _count: { _all: true },
      _max: { invoiceDate: true },
      orderBy: { _count: { vendorName: "desc" } },
      take: 12,
    }),
    prisma.invoice.findMany({
      where: { accountId, status: { not: "REJECTED" }, OR: [{ vendorName: has }, { invoiceNumber: has }] },
      select: { id: true, vendorName: true, invoiceNumber: true, invoiceDate: true, totalAmount: true, status: true, store: { select: { name: true } } },
      orderBy: [{ invoiceDate: { sort: "desc", nulls: "last" } }, { id: "desc" }],
      take: ROWS,
    }),
    // Every page calls an ingredient by its plain name ("Fries"), which is worked
    // out from the invoice's words and stored nowhere, so the database cannot
    // search it. The whole list is about a hundred short rows.
    prisma.canonicalIngredient.findMany({
      where: { accountId },
      select: { id: true, name: true, category: true, recipeUnit: true, costPerRecipeUnit: true },
      take: 1000,
    }),
    prisma.otterMenuItem.groupBy({
      by: ["itemName"],
      where: {
        store: { accountId },
        isModifier: false,
        itemName: has,
        date: { gte: new Date(businessQueryDate(new Date()).getTime() - DISH_DAYS * 86_400_000) },
      },
      _sum: { fpQuantitySold: true, tpQuantitySold: true },
      orderBy: { itemName: "asc" },
      take: 60,
    }),
    prisma.recipe.findMany({
      where: { accountId, itemName: has },
      select: { id: true, itemName: true, category: true },
      orderBy: { itemName: "asc" },
      take: 60,
    }),
    prisma.crewMember.findMany({
      where: {
        store: { accountId },
        OR: [
          { firstName: has },
          { lastName: has },
          ...(rest.length > 0
            ? [{ firstName: { startsWith: first, mode: "insensitive" as const }, lastName: { startsWith: rest.join(" "), mode: "insensitive" as const } }]
            : []),
        ],
      },
      select: { id: true, harriUserId: true, firstName: true, lastName: true, active: true, store: { select: { name: true } } },
      orderBy: [{ active: "desc" }, { firstName: "asc" }],
      take: ROWS * 3,
    }),
    ticket
      ? prisma.otterOrder.findMany({
          where: { store: { accountId }, externalDisplayId: has },
          select: { id: true, externalDisplayId: true, platform: true, referenceTimeLocal: true, subtotal: true, store: { select: { name: true } } },
          orderBy: { referenceTimeLocal: "desc" },
          take: ROWS,
        })
      : [],
    loadShownUnits(accountId),
  ])

  const items = named(ingredients, q, (i) => [plainName(i.name), i.name])

  // One vendor is written several ways; its page is found by the folded name.
  const byVendor = new Map<string, { name: string; n: number; last: Date | null }>()
  for (const v of vendors) {
    const key = vendorMatchKey(v.vendorName)
    const was = byVendor.get(key)
    const last = v._max.invoiceDate
    if (!was) byVendor.set(key, { name: normalizeVendorName(v.vendorName), n: v._count._all, last })
    else {
      was.n += v._count._all
      if (last && (!was.last || last > was.last)) was.last = last
    }
  }
  // One person has a crew row at each store they work.
  const byPerson = new Map<string, { id: string; name: string; active: boolean; stores: string[] }>()
  for (const p of people) {
    const name = [p.firstName.trim(), p.lastName?.trim()].filter(Boolean).join(" ")
    const key = p.harriUserId === null ? p.id : `harri-${p.harriUserId}`
    const store = shortStoreName(p.store.name)
    const was = byPerson.get(key)
    if (was) was.stores.push(store)
    else byPerson.set(key, { id: p.id, name, active: p.active, stores: [store] })
  }

  const groups: FoundGroup[] = [
    {
      title: "Vendors",
      rows: [...byVendor.values()].slice(0, VENDORS).map((v) => ({
        key: `vendor:${v.name}`,
        title: v.name,
        sub: `${plural(v.n, "invoice")}, latest ${day(v.last)}`,
        end: "",
        href: vendorHref(v.name),
      })),
    },
    {
      title: "Invoices",
      rows: invoices.map((i) => ({
        key: `invoice:${i.id}`,
        title: [normalizeVendorName(i.vendorName), i.invoiceNumber ? `#${i.invoiceNumber}` : ""].filter(Boolean).join(" "),
        sub: [i.store ? shortStoreName(i.store.name) : "No store yet", day(i.invoiceDate)].join(", ") + (i.status === "REVIEW" ? ". Needs a look" : ""),
        end: money(i.totalAmount, { cents: true }),
        href: invoiceHref(i.id),
      })),
    },
    {
      title: "Items you buy",
      rows: items.map((i) => ({
        key: `item:${i.id}`,
        title: plainName(i.name),
        sub: plainName(i.name).toLowerCase() === i.name.toLowerCase() ? (i.category ?? "Ingredient") : `On the bill: ${i.name}`,
        end: i.costPerRecipeUnit !== null && i.recipeUnit ? priceWords(i.costPerRecipeUnit, unitOf({ id: i.id, name: i.name, recipeUnit: i.recipeUnit })) : "No price yet",
        href: itemHref(i.id),
      })),
    },
    {
      title: "On the menu",
      rows: named(dishes, q, (d) => [d.itemName]).map((d) => {
        const sold = (d._sum.fpQuantitySold ?? 0) + (d._sum.tpQuantitySold ?? 0)
        return {
          key: `dish:${d.itemName}`,
          title: d.itemName,
          sub: `${count(sold)} sold in the last ${DISH_DAYS} days`,
          end: "",
          href: recentDishHref(d.itemName),
        }
      }),
    },
    {
      title: "Recipes",
      rows: named(recipes, q, (r) => [r.itemName]).map((r) => ({
        key: `recipe:${r.id}`,
        title: r.itemName,
        sub: r.category || "Recipe",
        end: "",
        href: recipeHref(r.id),
      })),
    },
    {
      title: "People",
      rows: [...byPerson.values()].slice(0, ROWS).map((p) => ({
        key: `person:${p.id}`,
        title: p.name,
        sub: p.stores.join(", ") + (p.active ? "" : ". No longer active"),
        end: "",
        href: personHref(p.id),
      })),
    },
    {
      title: "Orders",
      rows: orders.map((o) => ({
        key: `order:${o.id}`,
        title: `Order #${o.externalDisplayId}`,
        sub: `${shortStoreName(o.store.name)}, ${day(o.referenceTimeLocal)}`,
        end: o.subtotal === null ? "" : money(o.subtotal, { cents: true }),
        href: orderHref(o.id),
      })),
    },
  ]
  return groups.filter((g) => g.rows.length > 0)
}
