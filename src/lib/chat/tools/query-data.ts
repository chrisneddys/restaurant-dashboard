import { shortStoreName } from "@/lib/checks/names"
import { z } from "zod"
import { Prisma } from "@/generated/prisma/client"
import { dateRangeSchema, parseDateRange, resolveStoreIds, ymd } from "./_shared"
import type { ChatTool, ChatToolContext } from "./types"
import { loadShownUnits } from "@/lib/counter/adapters/shown-units"
import { unitWord } from "@/lib/counter/bill-units"
import { recipeUnitWords } from "@/lib/counter/shown-unit"
import { itemNames } from "./item-words"

/**
 * THE LOOK-IT-UP-ANYWAY TOOL.
 *
 * For the long tail of questions no dedicated lookup answers — "how many
 * orders asked for no onions last month", "which vendor sent the most
 * invoices in October", "list every 1-star review that mentions fries" — the
 * model can count, list and group rows from a fixed set of datasets.
 *
 * It does NOT write SQL. The model picks a dataset, columns, filters, groups
 * and aggregates from allowlists defined in this file, and the query is built
 * here from those names and bound parameters. So, by construction:
 *
 * - **Tenancy.** Every dataset carries its own account filter, always ANDed
 *   in with `ctx.accountId`. There is no way to name another account.
 * - **No personal data.** Only the columns listed below exist. Customer
 *   names, emails, phones, addresses, PINs, photos, invoice PDFs and raw
 *   extraction text are not in any dataset. Crew appear as first name and
 *   last initial, as on the Checks page.
 * - **Read-only.** The statement runs in a READ ONLY transaction with a 5 s
 *   statement timeout, on top of being a SELECT built from allowlists.
 * - **Small.** At most 200 rows come back; big datasets need a date range of
 *   at most 93 days.
 * - **Numbers match the pages.** A SUM or AVG over a money column is refused:
 *   sales, food cost, labour, commission and P&L totals carry rules (tax,
 *   discounts, missing days, commission rates) that only the dedicated
 *   lookups apply, so a raw sum here would print a second, different figure.
 *   Counting rows, listing real row values and MIN/MAX are allowed.
 */

type ColType = "text" | "number" | "date" | "bool"

interface Column {
  sql: string
  type: ColType
  about: string
  /** A dollar column: no SUM or AVG over it (see the module note). */
  money?: boolean
}

interface Dataset {
  about: string
  from: string
  /** The account filter, compared with a bound `accountId`. */
  account: string
  /** A condition on every read of the dataset, unless a filter names REJECTED itself. */
  always?: string
  /** Store id expression for `storeIds`, when the dataset has stores. */
  store?: string
  /** The same when a row belongs to two stores: either one matches. */
  stores?: string[]
  /** Day expression for `dateRange`. */
  date?: string
  /**
   * Set when `date` is a cast of a timestamp column. `dateRange` is then
   * applied to the raw column as a half-open range (index-friendly) instead
   * of casting every row. `tz` is the zone the cast read the day in: absent
   * for a zone-less local timestamp, a zone name for a UTC-stored one.
   * `@db.Date` columns need no entry; comparing them to a date is already
   * sargable.
   */
  dateRaw?: { col: string; tz?: string }
  /** True for datasets too large to read without a date range. */
  needsRange?: boolean
  columns: Record<string, Column>
  /** The column holding the row's own id. Always listed, so each row can open its page. */
  record?: string
  /** Default columns for a plain listing. */
  list: string[]
}

const shortName = (first: string, last: string) =>
  `CASE WHEN coalesce(${last}, '') = '' THEN ${first} ELSE ${first} || ' ' || upper(left(${last}, 1)) || '.' END`

const dayCols = (expr: string): Record<string, Column> => ({
  day: { sql: `to_char(${expr}, 'YYYY-MM-DD')`, type: "date", about: "calendar day" },
  week: { sql: `to_char(date_trunc('week', ${expr}), 'YYYY-MM-DD')`, type: "date", about: "Monday of the week" },
  month: { sql: `to_char(${expr}, 'YYYY-MM')`, type: "text", about: "YYYY-MM" },
  weekday: { sql: `trim(to_char(${expr}, 'Day'))`, type: "text", about: "Monday … Sunday" },
})

const STORE: Column = { sql: `s."name"`, type: "text", about: "store name" }

export const DATASETS = {
  orders: {
    about: "One row per delivery/online/in-store order from Otter.",
    from: `"OtterOrder" o JOIN "Store" s ON s."id" = o."storeId"`,
    account: `s."accountId"`,
    store: `o."storeId"`,
    date: `o."referenceTimeLocal"::date`,
    dateRaw: { col: `o."referenceTimeLocal"` },
    needsRange: true,
    columns: {
      store: STORE,
      ...dayCols(`o."referenceTimeLocal"`),
      hour: { sql: `extract(hour from o."referenceTimeLocal")::int`, type: "number", about: "hour of day, local" },
      orderNumber: { sql: `o."externalDisplayId"`, type: "text", about: "platform order number" },
      orderId: { sql: `o."id"`, type: "text", about: "internal id" },
      platform: { sql: `o."platform"`, type: "text", about: "doordash, ubereats, grubhub, website…" },
      fulfillment: { sql: `o."fulfillmentMode"`, type: "text", about: "delivery or pickup" },
      status: { sql: `o."orderStatus"`, type: "text", about: "order status" },
      subtotal: { sql: `o."subtotal"`, type: "number", money: true, about: "$" },
      discount: { sql: `o."discount"`, type: "number", money: true, about: "$" },
      tip: { sql: `o."tip"`, type: "number", money: true, about: "$" },
      total: { sql: `o."total"`, type: "number", money: true, about: "$" },
    },
    record: "orderId",
    list: ["store", "day", "hour", "orderNumber", "platform", "fulfillment", "total"],
  },
  order_items: {
    about: "One row per item on an order.",
    from: `"OtterOrderItem" i JOIN "OtterOrder" o ON o."id" = i."orderId" JOIN "Store" s ON s."id" = o."storeId"`,
    account: `s."accountId"`,
    store: `o."storeId"`,
    date: `o."referenceTimeLocal"::date`,
    dateRaw: { col: `o."referenceTimeLocal"` },
    needsRange: true,
    columns: {
      store: STORE,
      ...dayCols(`o."referenceTimeLocal"`),
      hour: { sql: `extract(hour from o."referenceTimeLocal")::int`, type: "number", about: "hour of day, local" },
      orderNumber: { sql: `o."externalDisplayId"`, type: "text", about: "platform order number" },
      orderId: { sql: `o."id"`, type: "text", about: "internal id" },
      platform: { sql: `o."platform"`, type: "text", about: "platform" },
      item: { sql: `i."name"`, type: "text", about: "menu item as ordered" },
      quantity: { sql: `i."quantity"`, type: "number", about: "count" },
      price: { sql: `i."price"`, type: "number", money: true, about: "$ line price" },
    },
    record: "orderId",
    list: ["store", "day", "orderNumber", "platform", "item", "quantity", "price"],
  },
  order_modifiers: {
    about: "One row per modifier on an ordered item (\"No onions\", \"Add cheese\", sauce choices).",
    from: `"OtterOrderSubItem" m JOIN "OtterOrderItem" i ON i."id" = m."orderItemId" JOIN "OtterOrder" o ON o."id" = i."orderId" JOIN "Store" s ON s."id" = o."storeId"`,
    account: `s."accountId"`,
    store: `o."storeId"`,
    date: `o."referenceTimeLocal"::date`,
    dateRaw: { col: `o."referenceTimeLocal"` },
    needsRange: true,
    columns: {
      store: STORE,
      ...dayCols(`o."referenceTimeLocal"`),
      platform: { sql: `o."platform"`, type: "text", about: "platform" },
      item: { sql: `i."name"`, type: "text", about: "the item it modifies" },
      orderId: { sql: `o."id"`, type: "text", about: "internal order id; countDistinct on this to count orders" },
      modifier: { sql: `m."name"`, type: "text", about: "the modifier" },
      group: { sql: `m."subHeader"`, type: "text", about: "modifier group heading" },
      quantity: { sql: `m."quantity"`, type: "number", about: "count" },
      price: { sql: `m."price"`, type: "number", money: true, about: "$ charged for it" },
    },
    record: "orderId",
    list: ["store", "day", "item", "modifier", "quantity", "price"],
  },
  menu_item_sales: {
    about: "Items sold per store per day from Otter's menu report, first- and third-party combined.",
    from: `"OtterMenuItem" mi JOIN "Store" s ON s."id" = mi."storeId"`,
    account: `s."accountId"`,
    store: `mi."storeId"`,
    date: `mi."date"`,
    needsRange: true,
    columns: {
      store: STORE,
      ...dayCols(`mi."date"`),
      category: { sql: `mi."category"`, type: "text", about: "menu category" },
      item: { sql: `mi."itemName"`, type: "text", about: "menu item" },
      isModifier: { sql: `mi."isModifier"`, type: "bool", about: "true for modifiers" },
      quantitySold: { sql: `(mi."fpQuantitySold" + mi."tpQuantitySold")`, type: "number", about: "units sold" },
      sales: { sql: `(mi."fpTotalSales" + mi."tpTotalSales")`, type: "number", money: true, about: "$ item sales" },
    },
    list: ["store", "day", "category", "item", "quantitySold"],
  },
  invoices: {
    about: "One row per supplier invoice.",
    from: `"Invoice" v LEFT JOIN "Store" s ON s."id" = v."storeId"`,
    account: `v."accountId"`,
    // Duplicate and refused copies are not bills.
    always: `v."status" <> 'REJECTED'`,
    store: `v."storeId"`,
    date: `v."invoiceDate"::date`,
    columns: {
      store: STORE,
      ...dayCols(`v."invoiceDate"`),
      vendor: { sql: `v."vendorName"`, type: "text", about: "vendor" },
      invoiceId: { sql: `v."id"`, type: "text", about: "internal id, for getInvoiceById" },
      invoiceNumber: { sql: `v."invoiceNumber"`, type: "text", about: "invoice number" },
      dueDate: { sql: `to_char(v."dueDate", 'YYYY-MM-DD')`, type: "date", about: "due date" },
      total: { sql: `v."totalAmount"`, type: "number", money: true, about: "$ invoice total" },
      status: { sql: `v."status"::text`, type: "text", about: "invoice status" },
      isReturn: { sql: `v."isReturn"`, type: "bool", about: "credit / return" },
    },
    record: "invoiceId",
    list: ["store", "day", "vendor", "invoiceNumber", "total", "status"],
  },
  invoice_lines: {
    about: "One row per line on a supplier invoice.",
    from: `"InvoiceLineItem" l JOIN "Invoice" v ON v."id" = l."invoiceId" LEFT JOIN "Store" s ON s."id" = v."storeId" LEFT JOIN "CanonicalIngredient" ci ON ci."id" = l."canonicalIngredientId"`,
    account: `v."accountId"`,
    // Duplicate and refused copies are not bills.
    always: `v."status" <> 'REJECTED'`,
    store: `v."storeId"`,
    date: `v."invoiceDate"::date`,
    columns: {
      store: STORE,
      ...dayCols(`v."invoiceDate"`),
      vendor: { sql: `v."vendorName"`, type: "text", about: "vendor" },
      invoiceId: { sql: `v."id"`, type: "text", about: "internal id" },
      invoiceNumber: { sql: `v."invoiceNumber"`, type: "text", about: "invoice number" },
      product: { sql: `l."productName"`, type: "text", about: "product as printed" },
      category: { sql: `l."category"`, type: "text", about: "line category" },
      ingredient: { sql: `ci."name"`, type: "text", about: "linked ingredient, null if unlinked" },
      quantity: { sql: `l."quantity"`, type: "number", about: "quantity" },
      unit: { sql: `l."unit"`, type: "text", about: "unit" },
      unitPrice: { sql: `l."unitPrice"`, type: "number", money: true, about: "$ per unit" },
      lineTotal: { sql: `l."extendedPrice"`, type: "number", money: true, about: "$ line total" },
    },
    record: "invoiceId",
    list: ["store", "day", "vendor", "product", "quantity", "unit", "unitPrice", "lineTotal"],
  },
  ratings: {
    about: "Guest ratings and review text from the delivery platforms.",
    from: `"OtterRating" r JOIN "Store" s ON s."id" = r."storeId"`,
    account: `s."accountId"`,
    store: `r."storeId"`,
    date: `(r."reviewedAt" AT TIME ZONE 'UTC' AT TIME ZONE 'America/Los_Angeles')::date`,
    dateRaw: { col: `r."reviewedAt"`, tz: "America/Los_Angeles" },
    columns: {
      store: STORE,
      ...dayCols(`(r."reviewedAt" AT TIME ZONE 'UTC' AT TIME ZONE 'America/Los_Angeles')`),
      platform: { sql: `r."platform"`, type: "text", about: "platform" },
      stars: { sql: `r."rating"`, type: "number", about: "1 to 5" },
      reviewId: { sql: `r."id"`, type: "text", about: "internal id" },
      review: { sql: `r."reviewText"`, type: "text", about: "what the guest wrote" },
      items: { sql: `r."orderItemNames"`, type: "text", about: "items on the order" },
      handled: { sql: `(r."handledAt" IS NOT NULL)`, type: "bool", about: "true once someone marked it handled" },
    },
    record: "reviewId",
    list: ["store", "day", "platform", "stars", "review", "items"],
  },
  alerts: {
    about: "The alert inbox: anomalies, price jumps, labour variance and more.",
    from: `"Alert" a JOIN "Store" s ON s."id" = a."storeId"`,
    account: `s."accountId"`,
    store: `a."storeId"`,
    date: `a."occurredOn"::date`,
    columns: {
      store: STORE,
      ...dayCols(`a."occurredOn"`),
      source: { sql: `a."source"::text`, type: "text", about: "detector" },
      severity: { sql: `a."severity"::text`, type: "text", about: "severity" },
      status: { sql: `a."status"::text`, type: "text", about: "open, acknowledged…" },
      title: { sql: `a."title"`, type: "text", about: "headline" },
      detail: { sql: `a."body"`, type: "text", about: "detail" },
    },
    list: ["store", "day", "severity", "status", "title"],
  },
  timekeeping: {
    about: "Harri clock-in/out alerts: early in, late out, missed breaks and punches.",
    from: `"HarriTimekeepingAlert" t JOIN "Store" s ON s."id" = t."storeId" LEFT JOIN "HarriEmployee" e ON e."storeId" = t."storeId" AND e."userId" = t."userId"`,
    account: `s."accountId"`,
    store: `t."storeId"`,
    date: `t."date"`,
    columns: {
      store: STORE,
      ...dayCols(`t."date"`),
      person: { sql: shortName(`e."firstName"`, `e."lastName"`), type: "text", about: "first name, last initial" },
      personId: { sql: `('harri-' || t."userId")`, type: "text", about: "internal id" },
      position: { sql: `coalesce(t."positionName", t."positionCode")`, type: "text", about: "position" },
      alert: { sql: `t."alertCode"`, type: "text", about: "Harri alert code" },
      minutesOff: { sql: `round(coalesce(t."timeDiffSec", 0) / 60.0)::int`, type: "number", about: "minutes early or late" },
    },
    record: "personId",
    list: ["store", "day", "person", "position", "alert", "minutesOff"],
  },
  check_submissions: {
    about: "Store cleaning checks on record, sent by the crew or closed by the app when time ran out.",
    from: `"CheckSubmission" c JOIN "Store" s ON s."id" = c."storeId"`,
    account: `s."accountId"`,
    store: `c."storeId"`,
    date: `c."businessDate"`,
    columns: {
      store: STORE,
      ...dayCols(`c."businessDate"`),
      check: { sql: `c."kind"::text`, type: "text", about: "MORNING, TRANSITION, EVENING" },
      crew: { sql: shortName(`split_part(c."crewName", ' ', 1)`, `nullif(split_part(c."crewName", ' ', 2), '')`), type: "text", about: "who submitted" },
      // The app closes a check nobody sent and stores 0 minutes late on it, which is not "on time".
      result: {
        sql: `CASE WHEN NOT c."autoClosed" THEN CASE WHEN c."lateMinutes" > 0 THEN 'late' ELSE 'on time' END WHEN coalesce(c."crewName", '') = '' THEN 'missed' ELSE 'partly done' END`,
        type: "text",
        about: "on time, late, partly done or missed",
      },
      lateMinutes: { sql: `CASE WHEN c."autoClosed" THEN NULL ELSE c."lateMinutes" END`, type: "number", about: "minutes past due when sent, 0 if on time, null if never sent" },
      flagged: { sql: `c."flaggedCount"`, type: "number", about: "items flagged" },
    },
    list: ["store", "day", "check", "crew", "result", "lateMinutes", "flagged"],
  },
  waste_log: {
    about: "Waste, theft, returns and other stock written off, as logged on the phone.",
    from: `"InventoryAdjustment" ad JOIN "Store" s ON s."id" = ad."storeId" JOIN "CanonicalIngredient" ci ON ci."id" = ad."canonicalIngredientId"`,
    account: `s."accountId"`,
    store: `ad."storeId"`,
    date: `(ad."occurredAt" AT TIME ZONE 'UTC' AT TIME ZONE 'America/Los_Angeles')::date`,
    dateRaw: { col: `ad."occurredAt"`, tz: "America/Los_Angeles" },
    columns: {
      store: STORE,
      ...dayCols(`(ad."occurredAt" AT TIME ZONE 'UTC' AT TIME ZONE 'America/Los_Angeles')`),
      ingredient: { sql: `ci."name"`, type: "text", about: "ingredient" },
      quantity: { sql: `ad."qty"`, type: "number", about: "in `unit`" },
      unit: { sql: `ci."recipeUnit"`, type: "text", about: "what quantity is counted in" },
      reason: { sql: `ad."reason"::text`, type: "text", about: "why" },
      note: { sql: `ad."note"`, type: "text", about: "note" },
    },
    list: ["store", "day", "ingredient", "quantity", "unit", "reason"],
  },
  store_moves: {
    about: "Stock one store sent another.",
    from: `"StockTransfer" mv JOIN "Store" s ON s."id" = mv."fromStoreId" JOIN "Store" d ON d."id" = mv."toStoreId" JOIN "CanonicalIngredient" ci ON ci."id" = mv."canonicalIngredientId"`,
    account: `s."accountId"`,
    // Either end: a move into the store asked about is that store's too.
    stores: [`mv."fromStoreId"`, `mv."toStoreId"`],
    date: `(mv."occurredAt" AT TIME ZONE 'UTC' AT TIME ZONE 'America/Los_Angeles')::date`,
    dateRaw: { col: `mv."occurredAt"`, tz: "America/Los_Angeles" },
    columns: {
      store: STORE,
      ...dayCols(`(mv."occurredAt" AT TIME ZONE 'UTC' AT TIME ZONE 'America/Los_Angeles')`),
      toStore: { sql: `d."name"`, type: "text", about: "the store that got it (store is the one that sent it)" },
      ingredient: { sql: `ci."name"`, type: "text", about: "ingredient" },
      quantity: { sql: `mv."qty"`, type: "number", about: "in `unit`" },
      unit: { sql: `ci."recipeUnit"`, type: "text", about: "what quantity is counted in" },
    },
    list: ["store", "toStore", "day", "ingredient", "quantity", "unit"],
  },
  tvs: {
    about: "The menu TVs: which store each is in and what it plays. Not whether it is on right now. Leave dateRange out: a date only narrows to TVs connected then.",
    from: `"Screen" sc JOIN "Store" s ON s."id" = sc."storeId" LEFT JOIN "ScreenPlaylist" pl ON pl."id" = sc."playlistId"`,
    account: `sc."accountId"`,
    store: `sc."storeId"`,
    date: `(sc."pairedAt" AT TIME ZONE 'UTC' AT TIME ZONE 'America/Los_Angeles')::date`,
    dateRaw: { col: `sc."pairedAt"`, tz: "America/Los_Angeles" },
    columns: {
      store: STORE,
      ...dayCols(`(sc."pairedAt" AT TIME ZONE 'UTC' AT TIME ZONE 'America/Los_Angeles')`),
      tv: { sql: `sc."name"`, type: "text", about: "the TV's name; day is when it was connected" },
      plays: { sql: `pl."name"`, type: "text", about: "what it plays the rest of the day, null if nothing is set" },
      atSetTimes: { sql: `(SELECT string_agg(DISTINCT tp."name", ', ') FROM "ScreenTime" st JOIN "ScreenPlaylist" tp ON tp."id" = st."playlistId" WHERE st."screenId" = sc."id")`, type: "text", about: "what else it plays, at the times set for it; null if none" },
    },
    list: ["store", "tv", "plays", "atSetTimes"],
  },
  decisions: {
    about: "Ideas from the Week ahead page someone marked done or skipped.",
    from: `"DecisionLog" dl JOIN "Store" s ON s."id" = dl."storeId"`,
    account: `s."accountId"`,
    store: `dl."storeId"`,
    date: `(dl."decidedAt" AT TIME ZONE 'UTC' AT TIME ZONE 'America/Los_Angeles')::date`,
    dateRaw: { col: `dl."decidedAt"`, tz: "America/Los_Angeles" },
    columns: {
      store: STORE,
      ...dayCols(`(dl."decidedAt" AT TIME ZONE 'UTC' AT TIME ZONE 'America/Los_Angeles')`),
      idea: { sql: `dl."opportunityTitle"`, type: "text", about: "what was suggested" },
      decided: { sql: `CASE dl."state"::text WHEN 'COMMITTED' THEN 'done' ELSE 'skipped' END`, type: "text", about: "done or skipped" },
      why: { sql: `dl."dismissReason"`, type: "text", about: "why it was skipped" },
      promised: { sql: `dl."predictedImpactUsdPerWeek"`, type: "number", money: true, about: "$ a week it was said to be worth" },
    },
    list: ["store", "day", "idea", "decided", "why"],
  },
} satisfies Record<string, Dataset>

type DatasetName = keyof typeof DATASETS
const DATASET_NAMES = Object.keys(DATASETS) as [DatasetName, ...DatasetName[]]

const MAX_ROWS = 200
const MAX_RANGE_DAYS = 93

const scalar = z.union([z.string(), z.number(), z.boolean()])
const params = z
  .object({
    dataset: z.enum(DATASET_NAMES).describe("Which dataset. The tool description lists each one's columns."),
    columns: z.array(z.string()).max(12).optional().describe("Columns to list. Ignored when aggregates are given (use groupBy)."),
    groupBy: z.array(z.string()).max(4).optional().describe("Columns to group by, e.g. ['item'] or ['store','week']."),
    aggregates: z
      .array(
        z
          .object({
            fn: z.enum(["count", "countDistinct", "sum", "avg", "min", "max"]),
            column: z.string().optional().describe("Omit for count of rows."),
          })
          .strict(),
      )
      .max(4)
      .optional(),
    filters: z
      .array(
        z
          .object({
            column: z.string(),
            op: z.enum(["eq", "neq", "gt", "gte", "lt", "lte", "in", "contains", "isNull", "notNull"]),
            value: z.union([scalar, z.array(scalar).max(50)]).optional(),
          })
          .strict(),
      )
      .max(8)
      .optional()
      .describe("'contains' is case-insensitive text match."),
    storeIds: z.array(z.string().min(1)).optional().describe("Store ids from listStores. Omit for every store."),
    dateRange: dateRangeSchema.optional().describe("Inclusive YYYY-MM-DD. Required for orders, order_items, order_modifiers and menu_item_sales; at most 93 days."),
    orderBy: z
      .array(z.object({ column: z.string(), dir: z.enum(["asc", "desc"]).optional() }).strict())
      .max(3)
      .optional()
      .describe("A column, or an aggregate alias such as count, sum_quantity, max_total."),
    limit: z.number().int().min(1).max(MAX_ROWS).optional().describe("Rows to return, default 50, at most 200."),
  })
  .strict()

type QueryDataResult = {
  dataset: DatasetName
  rows: Array<Record<string, QueryValue>>
  /** True when more rows matched than were returned. */
  truncated: boolean
  note: string
}

function col(ds: Dataset, name: string): Column {
  const c = Object.hasOwn(ds.columns, name) ? ds.columns[name] : undefined
  if (!c) throw new Error(`unknown column "${name}" for this dataset; columns: ${Object.keys(ds.columns).join(", ")}`)
  return c
}

/** Words a model reaches for, and the column that holds them. Tried in order, on the dataset that has one. */
const COLUMN_WORDS: Record<string, readonly string[]> = {
  id: ["invoiceId", "orderId", "orderNumber", "invoiceNumber"],
  number: ["invoiceNumber", "orderNumber"],
  date: ["day"],
  invoicedate: ["day"],
  orderdate: ["day"],
  createdat: ["day"],
  occurredat: ["day"],
  occurredon: ["day"],
  reviewedat: ["day"],
  storename: ["store"],
  location: ["store"],
  vendorname: ["vendor"],
  supplier: ["vendor"],
  amount: ["total", "lineTotal"],
  totalamount: ["total"],
  extendedprice: ["lineTotal"],
  name: ["item", "product", "ingredient", "title", "modifier"],
  itemname: ["item", "product"],
  productname: ["product", "item"],
  description: ["product", "detail"],
  qty: ["quantity", "quantitySold"],
  quantity: ["quantitySold"],
  sold: ["quantitySold"],
  rating: ["stars"],
  reviewtext: ["review"],
  text: ["review", "detail"],
  body: ["detail"],
}

const flat = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "")

/** The dataset's own name for a column the model named its own way, or null. */
function columnNamed(ds: Dataset, name: string): string | null {
  if (Object.hasOwn(ds.columns, name)) return name
  const want = flat(name)
  if (!want) return null
  const same = Object.keys(ds.columns).find((c) => flat(c) === want)
  if (same) return same
  return (Object.hasOwn(COLUMN_WORDS, want) ? COLUMN_WORDS[want] : []).find((c) => Object.hasOwn(ds.columns, c)) ?? null
}

/**
 * A near miss is repaired here instead of thrown back: every refusal cost the
 * owner another model step, and its text used to reach the screen.
 *
 * Only what cannot change the answer is repaired. A listed column that does
 * not exist is left out and named in `notes`; a filter, group, aggregate or
 * sort on one still fails in `buildQuery`, because leaving THAT out would
 * answer a different question.
 */
export function repairArgs(args: z.infer<typeof params>): { args: z.infer<typeof params>; notes: string[] } {
  const ds: Dataset = DATASETS[args.dataset]
  const notes: string[] = []
  const named = (c: string) => columnNamed(ds, c) ?? c
  const out: z.infer<typeof params> = { ...args }
  if (args.groupBy) out.groupBy = [...new Set(args.groupBy.map(named))]
  if (args.aggregates) out.aggregates = args.aggregates.map((a) => (a.column ? { ...a, column: named(a.column) } : a))
  if (out.groupBy?.length && !out.aggregates?.length) out.aggregates = [{ fn: "count" }]
  if (args.filters) out.filters = args.filters.map((f) => ({ ...f, column: named(f.column) }))

  const listing = !out.aggregates?.length
  if (listing && args.columns?.length) {
    const known = args.columns.map((c) => columnNamed(ds, c))
    const missing = args.columns.filter((_, i) => known[i] === null)
    out.columns = [...new Set(known.filter((c): c is string => c !== null))]
    if (missing.length > 0) notes.push(`This dataset has no ${missing.join(", ")}.`)
  }
  if (args.orderBy) {
    const aggregates = new Set((out.aggregates ?? []).map((a) => aliasOf(a.fn, a.column)))
    out.orderBy = args.orderBy.map((o) => (aggregates.has(o.column) ? o : { ...o, column: named(o.column) }))
    if (listing) {
      // A list may be sorted by a column nobody asked to see; the statement
      // sorts by selected names, so it is selected.
      const selected = out.columns?.length ? out.columns : ds.list
      const extra = out.orderBy.map((o) => o.column).filter((c) => Object.hasOwn(ds.columns, c) && !selected.includes(c))
      if (extra.length > 0) out.columns = [...selected, ...new Set(extra)]
    }
  }
  // A listed row carries its own id, asked for or not: it is what opens it.
  if (listing && ds.record) out.columns = [...new Set([...(out.columns?.length ? out.columns : ds.list), ds.record])]
  return { args: out, notes }
}

const aliasOf = (fn: string, column?: string) => (column ? `${fn}_${column}` : fn)

function filterSql(ds: Dataset, f: z.infer<typeof params>["filters"] extends (infer T)[] | undefined ? T : never): Prisma.Sql {
  const c = col(ds, f.column)
  const expr = Prisma.raw(c.sql)
  // Rows come back with the short store name, so either spelling has to find the store.
  if ((c === STORE || f.column === "toStore") && f.value !== undefined && ["eq", "neq", "in", "contains"].includes(f.op)) {
    const names = [f.value].flat()
    if (names.length === 0) throw new Error(`filter on ${f.column} with in needs values`)
    const any = Prisma.join(
      names.map((v) => Prisma.sql`strpos(lower(${expr}::text), lower(${shortStoreName(String(v))})) > 0`),
      " OR ",
    )
    return f.op === "neq" ? Prisma.sql`NOT (${any})` : Prisma.sql`(${any})`
  }
  const need = () => {
    if (f.value === undefined || Array.isArray(f.value)) throw new Error(`filter on ${f.column} with ${f.op} needs one value`)
    return f.value
  }
  switch (f.op) {
    case "isNull":
      return Prisma.sql`${expr} IS NULL`
    case "notNull":
      return Prisma.sql`${expr} IS NOT NULL`
    case "contains":
      return Prisma.sql`strpos(lower(${expr}::text), lower(${String(need())})) > 0`
    case "in": {
      const vals = Array.isArray(f.value) ? f.value : f.value === undefined ? [] : [f.value]
      if (vals.length === 0) throw new Error(`filter on ${f.column} with in needs values`)
      return Prisma.sql`${expr} IN (${Prisma.join(vals)})`
    }
    default: {
      const op = { eq: "=", neq: "<>", gt: ">", gte: ">=", lt: "<", lte: "<=" }[f.op]
      return Prisma.sql`${expr} ${Prisma.raw(op)} ${need()}`
    }
  }
}

/** Only a filter that names REJECTED is a question about the refused copies: "not PENDING" is not. */
function asksForRejected(f: { column: string; op: string; value?: unknown }): boolean {
  if (f.column !== "status" || (f.op !== "eq" && f.op !== "in")) return false
  return [f.value].flat().some((v) => String(v).toUpperCase() === "REJECTED")
}

/** Build the statement. Exported for tests: every identifier in it comes from `DATASETS`. */
export function buildQuery(
  args: z.infer<typeof params>,
  scope: { accountId: string; storeIds: string[] | null; from: Date | null; to: Date | null },
): Prisma.Sql {
  const ds: Dataset = DATASETS[args.dataset]
  const aggs = args.aggregates ?? []
  const groups = args.groupBy ?? []

  if (groups.length > 0 && aggs.length === 0) throw new Error("groupBy needs at least one aggregate, e.g. { fn: \"count\" }")

  const select: Prisma.Sql[] = []
  const aliases = new Set<string>()
  if (aggs.length > 0) {
    for (const g of groups) {
      select.push(Prisma.sql`${Prisma.raw(col(ds, g).sql)} AS ${Prisma.raw(`"${g}"`)}`)
      aliases.add(g)
    }
    for (const a of aggs) {
      const alias = aliasOf(a.fn, a.column)
      aliases.add(alias)
      if (!a.column) {
        if (a.fn !== "count") throw new Error(`${a.fn} needs a column`)
        select.push(Prisma.sql`count(*)::int AS ${Prisma.raw(`"${alias}"`)}`)
        continue
      }
      const c = col(ds, a.column)
      if (c.money && (a.fn === "sum" || a.fn === "avg")) {
        throw new Error(
          `refused: ${a.fn} of ${a.column} is a money total. Use the dedicated lookup (getDailySales, getPlatformBreakdown, getInvoiceSpend, sumInvoiceLines, getPnlSummary, getLaborActuals) so the figure matches the dashboard.`,
        )
      }
      if ((a.fn === "sum" || a.fn === "avg") && c.type !== "number") throw new Error(`${a.fn} needs a number column`)
      const e = Prisma.raw(c.sql)
      const sql =
        a.fn === "count" ? Prisma.sql`count(${e})::int`
        : a.fn === "countDistinct" ? Prisma.sql`count(DISTINCT ${e})::int`
        : a.fn === "sum" ? Prisma.sql`sum(${e})::float8`
        : a.fn === "avg" ? Prisma.sql`avg(${e})::float8`
        : a.fn === "min" ? Prisma.sql`min(${e})`
        : Prisma.sql`max(${e})`
      select.push(Prisma.sql`${sql} AS ${Prisma.raw(`"${alias}"`)}`)
    }
  } else {
    const names = args.columns && args.columns.length > 0 ? args.columns : ds.list
    for (const n of names) {
      select.push(Prisma.sql`${Prisma.raw(col(ds, n).sql)} AS ${Prisma.raw(`"${n}"`)}`)
      aliases.add(n)
    }
  }

  const where: Prisma.Sql[] = [Prisma.sql`${Prisma.raw(ds.account)} = ${scope.accountId}`]
  // A question about the refused copies themselves names the status.
  if (ds.always && !(args.filters ?? []).some(asksForRejected)) where.push(Prisma.raw(ds.always))
  if (scope.storeIds && ds.store) where.push(Prisma.sql`${Prisma.raw(ds.store)} IN (${Prisma.join(scope.storeIds)})`)
  if (scope.from && scope.to && ds.date) {
    where.push(dateRangeSql(ds, scope.from, scope.to))
  }
  if (scope.storeIds && ds.stores) {
    const ids = Prisma.join(scope.storeIds)
    where.push(Prisma.sql`(${Prisma.join(ds.stores.map((c) => Prisma.sql`${Prisma.raw(c)} IN (${ids})`), " OR ")})`)
  }
  for (const f of args.filters ?? []) where.push(filterSql(ds, f))

  const order: Prisma.Sql[] = []
  for (const o of args.orderBy ?? []) {
    if (!aliases.has(o.column)) throw new Error(`orderBy "${o.column}" must be one of the selected columns or aggregates: ${[...aliases].join(", ")}`)
    order.push(Prisma.sql`${Prisma.raw(`"${o.column}"`)} ${Prisma.raw(o.dir === "asc" ? "ASC" : "DESC")} NULLS LAST`)
  }

  const limit = Math.min(args.limit ?? 50, MAX_ROWS) + 1
  return Prisma.sql`SELECT ${Prisma.join(select)} FROM ${Prisma.raw(ds.from)} WHERE ${Prisma.join(where, " AND ")}${
    aggs.length > 0 && groups.length > 0 ? Prisma.sql` GROUP BY ${Prisma.join(groups.map((g) => Prisma.raw(col(ds, g).sql)))}` : Prisma.empty
  }${order.length > 0 ? Prisma.sql` ORDER BY ${Prisma.join(order)}` : Prisma.empty} LIMIT ${limit}`
}

/**
 * `day BETWEEN from AND to` (inclusive days), written so an index on the raw
 * column can be used. For a timestamp column that is `col >= from AND col <
 * to + 1 day`, with the bounds converted from the dataset's zone to the
 * column's when the column holds UTC. Same rows as the cast.
 */
function dateRangeSql(ds: Dataset, from: Date, to: Date): Prisma.Sql {
  if (!ds.dateRaw || !ds.date) {
    return Prisma.sql`${Prisma.raw(ds.date as string)} BETWEEN ${from}::date AND ${to}::date`
  }
  const { col, tz } = ds.dateRaw
  const c = Prisma.raw(col)
  if (!tz) {
    return Prisma.sql`${c} >= ${from}::date AND ${c} < (${to}::date + 1)`
  }
  const zone = Prisma.raw(`'${tz}'`)
  return Prisma.sql`${c} >= (${from}::date::timestamp AT TIME ZONE ${zone} AT TIME ZONE 'UTC') AND ${c} < ((${to}::date + 1)::timestamp AT TIME ZONE ${zone} AT TIME ZONE 'UTC')`
}

function plain(v: unknown): string | number | boolean | null {
  if (v === null || v === undefined) return null
  if (typeof v === "bigint") return Number(v)
  if (v instanceof Date) return ymd(v)
  if (typeof v === "number") return Math.round(v * 100) / 100
  if (typeof v === "string" || typeof v === "boolean") return v
  if (typeof v === "object" && "toNumber" in (v as object)) return Number((v as { toNumber: () => number }).toNumber())
  return String(v)
}

type QueryValue = string | number | boolean | null

/**
 * Item names, bill codes and logged amounts as the rest of the app says them.
 * A name used in a filter still has to be the stored one, so it is kept beside
 * the plain name as `invoiceName`.
 */
async function inAppWords(
  rows: Array<Record<string, QueryValue>>,
  dataset: DatasetName,
  ctx: ChatToolContext,
): Promise<Array<Record<string, QueryValue>>> {
  const tidy = (r: Record<string, QueryValue>) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, plain(v)]))
  if (dataset !== "waste_log" && dataset !== "store_moves" && dataset !== "invoice_lines") return rows.map(tidy)
  const names = [...new Set(rows.flatMap((r) => (typeof r.ingredient === "string" ? [r.ingredient] : [])))]
  const measured = dataset !== "invoice_lines" && names.length > 0 && rows.some((r) => typeof r.unit === "string")
  const [items, unitOf] = measured
    ? await Promise.all([
        ctx.prisma.canonicalIngredient.findMany({
          where: { accountId: ctx.accountId, name: { in: names } },
          select: { id: true, name: true, recipeUnit: true },
        }),
        loadShownUnits(ctx.accountId, ctx.prisma),
      ])
    : [[], null]
  const byName = new Map(items.map((i) => [i.name, i]))
  return rows.map((r) => {
    const out = { ...r }
    if (dataset === "invoice_lines" && typeof r.unit === "string") out.unit = unitWord(r.unit)
    if (typeof r.ingredient !== "string") return tidy(out)
    const { name, invoiceName } = itemNames(r.ingredient)
    out.ingredient = name
    if (invoiceName) out.invoiceName = invoiceName
    const item = byName.get(r.ingredient)
    if (item?.recipeUnit && unitOf && r.unit === item.recipeUnit) {
      const shown = unitOf({ id: item.id, name: item.name, recipeUnit: item.recipeUnit })
      const amounts = Object.keys(r).filter((k) => k === "quantity" || /^(sum|avg|min|max)_quantity$/.test(k))
      // One unit for the row: the small one only when every amount on it is small.
      const small = amounts.length > 0 && amounts.every((k) => Math.abs(Number(r[k]) / shown.per) < 0.1)
      const unit = small ? recipeUnitWords({ name: item.name, recipeUnit: item.recipeUnit }) : shown
      for (const k of amounts) if (r[k] !== null) out[k] = Number(r[k]) / unit.per
      out.unit = unit.noun
    }
    return tidy(out)
  })
}

/** One line per dataset for the tool's own description, so no turn has to look the columns up first. */
function catalogLine(): string {
  const everyday = new Set(["store", "day", "week", "month", "weekday"])
  return (Object.entries(DATASETS) as Array<[string, Dataset]>)
    .map(
      ([name, ds]) =>
        `${name}${ds.needsRange ? "*" : ""}(${Object.keys(ds.columns).filter((c) => !everyday.has(c)).join(", ")})`,
    )
    .join("; ")
}

/** The dataset catalogue describeSchema prints for domain "explore". */
export function datasetCatalog(): Array<{ dataset: string; about: string; columns: string; needsDateRange: boolean }> {
  return (Object.entries(DATASETS) as Array<[string, Dataset]>).map(([name, ds]) => ({
    dataset: name,
    about: ds.about,
    columns: Object.entries(ds.columns)
      .map(([c, def]) => `${c}${def.money ? " ($)" : ""}`)
      .join(", "),
    needsDateRange: Boolean(ds.needsRange),
  }))
}

export const queryData: ChatTool<typeof params, QueryDataResult> = {
  name: "queryData",
  description:
    "Fallback for questions no other lookup answers: count, list or group rows from a fixed dataset. Datasets and their columns (each also has store, day, week, month, weekday; * needs a dateRange): " +
    catalogLine() +
    ". Use these names exactly; there is no need to call describeSchema first. Good for 'how many orders asked for no onions', 'which vendor sent the most invoices', 'list the 1-star reviews that mention fries'. Refuses sum/avg of dollar columns: sales, food cost, labour, commission and P&L totals must come from their own lookups. Never the first choice when a dedicated lookup exists.",
  parameters: params,
  async execute(asked, ctx) {
    const { args, notes } = repairArgs(asked)
    const ds: Dataset = DATASETS[args.dataset]
    const storeIds = args.storeIds ? await resolveStoreIds(ctx, args.storeIds) : null
    let from: Date | null = null
    let to: Date | null = null
    if (args.dateRange) {
      ;({ from, to } = parseDateRange(args.dateRange))
      if (ds.needsRange && (to.getTime() - from.getTime()) / 86_400_000 > MAX_RANGE_DAYS - 1) {
        throw new Error(`dateRange is limited to ${MAX_RANGE_DAYS} days`)
      }
    } else if (ds.needsRange) {
      throw new Error(`${args.dataset} needs a dateRange (at most ${MAX_RANGE_DAYS} days)`)
    }

    const sql = buildQuery(args, { accountId: ctx.accountId, storeIds, from, to })
    const raw = await ctx.prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe("SET TRANSACTION READ ONLY")
      await tx.$executeRawUnsafe("SET LOCAL statement_timeout = 5000")
      return tx.$queryRaw<Array<Record<string, unknown>>>(sql)
    })

    const limit = Math.min(args.limit ?? 50, MAX_ROWS)
    const rows = raw.slice(0, limit).map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, (k === "store" || k === "toStore") && typeof v === "string" ? shortStoreName(v) : k.includes("quantity") ? (v as QueryValue) : plain(v)])))
    return {
      dataset: args.dataset,
      rows: await inAppWords(rows, args.dataset, ctx),
      truncated: raw.length > limit,
      note:
        notes.map((n) => `${n} `).join("") +
        "Rows as recorded, not a dashboard figure. Quote counts and listed values as found. " +
        "Dollar values are row values (an order's total, a line's price), never a reconciled sales or cost figure.",
    }
  },
}
