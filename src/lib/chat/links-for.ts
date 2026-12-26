import { recentDishHref } from "@/lib/counter/dish-link"
import { shortStoreName } from "@/lib/checks/names"
import { CHECK_LABEL, type CheckKindName } from "@/lib/checks/time"
import {
  checkDayHref,
  invoiceHref,
  itemHref,
  menuItemHref,
  orderHref,
  ordersHref,
  pageAtHref,
  personHref,
  recipeHref,
  reviewsHref,
  storeDayHref,
  vendorHref,
} from "@/lib/counter/links"

/**
 * THE PAGE BEHIND EVERY RECORD A LOOK-UP RETURNED.
 *
 * The model never writes a link. A look-up's rows already carry the id of
 * each invoice, person, item, day and order, so the server turns those ids
 * into addresses here (with `src/lib/counter/links.ts`, the same helpers the
 * pages use) and the answer matches its own words against them. A record the
 * look-ups did not return cannot be linked, which is the point: an address
 * in an answer is always one that exists.
 *
 * One walk over the result rather than one rule per tool: the tools share
 * field names (`invoiceId`, `vendor`, `storeId`, `date`…), so a new look-up
 * that names its fields the same way is linked with no change here.
 *
 * Desk addresses. The phone maps them when it draws them (`useSurfaceHref`).
 */

export type AnswerLinkKind =
  | "invoice"
  | "order"
  | "review"
  | "person"
  | "check"
  | "item"
  | "recipe"
  | "menu"
  | "vendor"
  | "day"
  | "hour"
  | "page"

export interface AnswerLink {
  kind: AnswerLinkKind
  /** What the link opens, in the owner's words: "Sysco #396436", "Tue, Dec 22 at Glendale". */
  label: string
  href: string
  /** How an answer may write it. Matched as whole words, longest first. */
  words: string[]
}

const MAX_LINKS = 90

type Rec = Record<string, unknown>
const isRec = (v: unknown): v is Rec => typeof v === "object" && v !== null && !Array.isArray(v)
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null)
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null)
const DAY = /^\d{4}-\d{2}-\d{2}$/
const dayIn = (v: unknown): string | null => {
  const s = str(v)?.slice(0, 10) ?? ""
  return DAY.test(s) ? s : null
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"]
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]

/** "Tue, Dec 22" */
function dayWords(day: string): { label: string; words: string[] } {
  const [y, m, d] = day.split("-").map(Number)
  const month = MONTHS[m - 1] ?? ""
  const weekday = WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]
  return {
    label: `${weekday}, ${month.slice(0, 3)} ${d}`,
    words: [`${month.slice(0, 3)} ${d}`, `${month} ${d}`, day],
  }
}

const cents = (n: number) => `$${Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

/** First words too plain to stand for a vendor on their own. */
const PLAIN_FIRST = new Set(["american", "individual", "restaurant", "golden", "united", "national", "general", "fresh", "premium", "quality", "southern", "western", "pacific", "california"])

/** "Sysco Los Angeles" is also written "Sysco". */
function vendorWords(name: string): string[] {
  const first = name.split(/\s+/)[0].replace(/[^\p{L}\p{N}'’-]/gu, "")
  return first.length >= 5 && first !== name && !PLAIN_FIRST.has(first.toLowerCase()) ? [name, first] : [name]
}

function hourWords(h: number): string[] {
  const n = h % 12 === 0 ? 12 : h % 12
  const half = h < 12 ? "AM" : "PM"
  return [`${n} ${half}`, `${n}${half}`, `${n}:00 ${half}`, `${n} ${half.toLowerCase()}`, `${n}${half.toLowerCase()}`, `${n}:00 ${half.toLowerCase()}`]
}

/** What `findRecord` hands back, by its own kind words. A vendor's id is its name. */
const FOUND: Record<string, { kind: AnswerLinkKind; href: (id: string) => string }> = {
  vendor: { kind: "vendor", href: vendorHref },
  invoice: { kind: "invoice", href: invoiceHref },
  item: { kind: "item", href: itemHref },
  person: { kind: "person", href: personHref },
  order: { kind: "order", href: orderHref },
  dish: { kind: "menu", href: recentDishHref },
  recipe: { kind: "recipe", href: recipeHref },
}

/** What the rows above this one already said. */
interface At {
  storeId: string | null
  storeName: string | null
  day: string | null
}

export interface LinkStore {
  id: string
  name: string
}

const KIND_OF_LABEL = new Map(
  (Object.keys(CHECK_LABEL) as CheckKindName[]).map((k) => [CHECK_LABEL[k].en.toLowerCase(), k]),
)

function storeOf(r: Rec, at: At, stores: readonly LinkStore[]): Pick<At, "storeId" | "storeName"> {
  const named = str(r.storeName) ?? str(r.store)
  const id = str(r.storeId)
  if (id) {
    const known = stores.find((s) => s.id === id)
    return { storeId: id, storeName: known?.name ?? named }
  }
  if (named) {
    const hit = stores.find((s) => s.name === named || shortStoreName(s.name) === shortStoreName(named))
    return hit ? { storeId: hit.id, storeName: hit.name } : { storeId: null, storeName: named }
  }
  return at
}

function dayOf(r: Rec): string | null {
  return (
    dayIn(r.date) ??
    dayIn(r.day) ??
    dayIn(r.invoiceDate) ??
    dayIn(r.referenceTimeLocal) ??
    dayIn(r.reviewedAt) ??
    dayIn(r.occurredOn)
  )
}

/**
 * The links one row carries, the record it IS first. A row that is an invoice
 * also names a vendor and a day; its own page is the invoice.
 */
function linksOfRow(r: Rec, at: At, today: string): AnswerLink[] {
  const out: AnswerLink[] = []
  const where = at.storeName ? ` at ${shortStoreName(at.storeName)}` : ""
  const vendor = str(r.vendor) ?? str(r.vendorName)
  const number = str(r.invoiceNumber) ?? str(r.number)
  const id = str(r.id)

  // A search hit says what it is and what it is called.
  const open = str(r.recordKind) ? FOUND[str(r.recordKind) as string] : undefined
  const title = str(r.title)
  const foundId = id ?? str(r.personId)
  if (open && foundId && title) out.push({ kind: open.kind, label: title, href: open.href(foundId), words: [title, ...(title.match(/#\S{4,}/g) ?? [])] })

  const invoiceId = str(r.invoiceId) ?? (id && vendor && "number" in r ? id : null)
  if (invoiceId) {
    const total = num(r.totalAmount) ?? num(r.total)
    out.push({
      kind: "invoice",
      label: [vendor ?? "Invoice", number ? `#${number}` : ""].filter(Boolean).join(" "),
      href: invoiceHref(invoiceId),
      words: [...(number && number.length >= 4 ? [`#${number}`, number] : []), ...(total ? [cents(total)] : [])],
    })
  }

  const ticket = str(r.externalDisplayId) ?? str(r.orderNumber)
  const orderId = str(r.orderId) ?? (id && ("externalDisplayId" in r || "referenceTimeLocal" in r) ? id : null)
  if (orderId) {
    out.push({
      kind: "order",
      label: ticket ? `Order #${ticket.replace(/^#/, "")}` : `Order${where}`,
      href: orderHref(orderId),
      words: ticket && ticket.length >= 3 ? [`#${ticket.replace(/^#/, "")}`, ticket] : [],
    })
  }

  const reviewId = str(r.reviewId)
  if (reviewId) {
    const stars = num(r.rating) ?? num(r.stars)
    out.push({
      kind: "review",
      label: `${stars ? `${stars}-star review` : "Review"}${where}`,
      href: reviewsHref({ storeId: at.storeId, review: reviewId }),
      words: [],
    })
  }

  const personId = str(r.personId)
  const person = str(r.name) ?? str(r.person)
  if (personId && person) {
    out.push({ kind: "person", label: person, href: personHref(personId), words: [person] })
  }

  const kind = KIND_OF_LABEL.get((str(r.check) ?? "").toLowerCase())
  if (kind && at.storeId && at.day) {
    out.push({
      kind: "check",
      label: `${CHECK_LABEL[kind].en} check${where}, ${dayWords(at.day).label}`,
      href: checkDayHref({ storeId: at.storeId, day: at.day, kind }),
      words: [],
    })
  }

  const boughtId = str(r.canonicalIngredientId) ?? str(r.ingredientId) ?? str(r.itemId)
  const bought = str(r.name) ?? str(r.ingredient) ?? str(r.item)
  if (boughtId && bought) out.push({ kind: "item", label: bought, href: itemHref(boughtId), words: [bought] })

  const recipeId = str(r.recipeId)
  const dish = str(r.itemName) ?? str(r.menuItem)
  if (recipeId && dish) out.push({ kind: "recipe", label: dish, href: recipeHref(recipeId), words: [dish] })
  else if (dish) out.push({ kind: "menu", label: dish, href: menuItemHref(dish), words: [dish] })

  if (vendor) out.push({ kind: "vendor", label: vendor, href: vendorHref(vendor), words: vendorWords(vendor) })

  const day = dayOf(r)
  // A day still to come has a forecast and no page.
  if (day && day <= today) {
    const { label, words } = dayWords(day)
    out.push({
      kind: "day",
      label: `${label}${where}`,
      href: at.storeId ? storeDayHref(at.storeId, day) : pageAtHref("/dashboard/analytics", { from: day, to: day }),
      words,
    })
  }

  const hour = num(r.hour)
  if (hour !== null && at.day && at.day <= today && num(r.count) !== 0) {
    out.push({
      kind: "hour",
      label: `${hourWords(hour)[0]} orders${where}, ${dayWords(at.day).label}`,
      href: ordersHref({ storeId: at.storeId, day: at.day, hour }),
      words: hourWords(hour),
    })
  }
  return out
}

/** The page a table row opens: the record it is, or nothing. */
export function rowHref(row: Record<string, unknown>, today: string, stores: readonly LinkStore[] = []): string | undefined {
  const at: At = { ...storeOf(row, { storeId: null, storeName: null, day: null }, stores), day: dayOf(row) }
  return linksOfRow(row, at, today)[0]?.href
}

/** Tool → the page that shows the same figures, for "where this comes from". */
const PAGES: Record<string, readonly [label: string, path: string]> = {
  getDailySales: ["Sales", "/dashboard/analytics"],
  getHourlyTrend: ["Sales", "/dashboard/analytics"],
  compareSales: ["Sales", "/dashboard/analytics"],
  getPlatformBreakdown: ["Sales", "/dashboard/analytics"],
  getStoreBreakdown: ["Sales", "/dashboard/analytics"],
  getChannelMix: ["Sales", "/dashboard/analytics"],
  getRefunds: ["Sales", "/dashboard/analytics"],
  getPnlSummary: ["P&L", "/dashboard/pnl"],
  searchPnlHistory: ["P&L", "/dashboard/pnl"],
  getCogsByItem: ["Food cost", "/dashboard/cogs"],
  getLaborActuals: ["Labor", "/dashboard/labor"],
  getCrewAndSchedule: ["Labor", "/dashboard/labor"],
  getCleaningChecks: ["Store checks", "/dashboard/checks/history"],
  listInvoices: ["All invoices", "/dashboard/invoices/all"],
  searchInvoices: ["All invoices", "/dashboard/invoices/all"],
  getTopInvoices: ["All invoices", "/dashboard/invoices/all"],
  getInvoiceSpend: ["Vendors", "/dashboard/operations/vendors"],
  getItemSpend: ["Ingredients", "/dashboard/ingredients"],
  getIngredientPrices: ["Ingredients", "/dashboard/ingredients"],
  getTopMenuItems: ["Product mix", "/dashboard/product-mix"],
  getMenuPrices: ["Menu", "/dashboard/menu/catalog"],
  getMenuEngineering: ["Menu profit", "/dashboard/menu-profit"],
  rankRecipes: ["Recipes", "/dashboard/recipes"],
  listRecipesByCategory: ["Recipes", "/dashboard/recipes"],
  getRatings: ["Reviews", "/dashboard/analytics/reviews"],
  getAlerts: ["Alerts", "/dashboard/alerts"],
  getOpenAnomalies: ["Alerts", "/dashboard/alerts"],
  getInventoryStatus: ["Inventory", "/dashboard/count"],
  getInventoryCoverage: ["Inventory", "/dashboard/count"],
  getCountAndWaste: ["Inventory", "/dashboard/count"],
  listStockCounts: ["Past inventories", "/dashboard/operations/inventory/counts"],
  listOrdersByDay: ["Orders", "/dashboard/orders"],
  getOrderItemFrequency: ["Orders", "/dashboard/orders"],
  getShopOrders: ["Shop orders", "/dashboard/shop/orders"],
  getStoreSettings: ["Stores", "/dashboard/stores"],
  getOperationalCosts: ["Stores", "/dashboard/stores"],
}

/** Pages that read no `?range=`: their link carries the store alone. */
const NO_DATES = new Set(["/dashboard/count", "/dashboard/stores", "/dashboard/shop/orders", "/dashboard/recipes", "/dashboard/menu/catalog", "/dashboard/analytics/reviews", "/dashboard/alerts", "/dashboard/checks/history", "/dashboard/operations/inventory/counts"])

/** Which look-up a page link stands for is its label; the source chip under an answer uses it. */
export function pageLinkFor(toolName: string, args: unknown): AnswerLink | null {
  const page = PAGES[toolName]
  if (!page) return null
  const [label, path] = page
  const a = isRec(args) ? args : {}
  const ids = Array.isArray(a.storeIds) ? a.storeIds.filter((x): x is string => typeof x === "string") : []
  const range = isRec(a.dateRange) ? a.dateRange : isRec(a.periodA) ? a.periodA : {}
  const dated = !NO_DATES.has(path)
  return {
    kind: "page",
    label,
    href: pageAtHref(path, {
      storeId: ids.length === 1 ? ids[0] : null,
      from: dated ? dayIn(range.from) : null,
      to: dated ? dayIn(range.to) : null,
    }),
    words: [],
  }
}

/** Every address behind one look-up's result, records before the page they are on. */
export function linksFor(input: {
  toolName: string
  args: unknown
  result: unknown
  stores: readonly LinkStore[]
  /** LA business day, `YYYY-MM-DD`. */
  today: string
}): AnswerLink[] {
  const byHref = new Map<string, AnswerLink>()
  const add = (l: AnswerLink) => {
    const was = byHref.get(l.href)
    if (was) was.words = [...new Set([...was.words, ...l.words])]
    else if (byHref.size < MAX_LINKS) byHref.set(l.href, { ...l, words: [...new Set(l.words)] })
  }

  const a = isRec(input.args) ? input.args : {}
  const ids = Array.isArray(a.storeIds) ? a.storeIds : []
  const only = ids.length === 1 ? input.stores.find((s) => s.id === ids[0]) : input.stores.length === 1 ? input.stores[0] : undefined
  const range = isRec(a.dateRange) ? a.dateRange : {}
  const from = dayIn(range.from)
  const start: At = {
    storeId: only?.id ?? null,
    storeName: only?.name ?? null,
    // One day asked for: an hour in the result is an hour of that day.
    day: from && from === dayIn(range.to) ? from : dayIn(a.date),
  }

  const walk = (v: unknown, at: At, depth: number) => {
    if (depth > 6) return
    if (Array.isArray(v)) {
      for (const x of v) walk(x, at, depth + 1)
      return
    }
    if (!isRec(v)) return
    const here: At = { ...storeOf(v, at, input.stores), day: dayOf(v) ?? at.day }
    for (const l of linksOfRow(v, here, input.today)) add(l)
    for (const [key, x] of Object.entries(v)) if (key !== "present" && typeof x === "object") walk(x, here, depth + 1)
  }
  walk(input.result, start, 0)

  const page = pageLinkFor(input.toolName, input.args)
  if (page) {
    // Never lost to the cap: it is the one link every answer can offer.
    const links = [...byHref.values()]
    return byHref.has(page.href) ? links : [...links, page]
  }
  return [...byHref.values()]
}
