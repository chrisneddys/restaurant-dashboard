import { asksWhichCopy, copiesOf } from "@/lib/bill-copies"
import { prisma } from "@/lib/prisma"
import { getScopedStores } from "@/lib/account-stores"
import { isFeeRow, tieOut, type TieOut } from "@/lib/invoice-charges"
import { normalizeVendorName } from "@/lib/vendor-normalize"
import { count, money, plural, pluralWord, titleCase } from "@/lib/counter/format"
import { comparisonRange, rangeLabel, toQueryBounds, type DateRange } from "@/lib/counter/date-range"
import type { ChartSpec } from "@/lib/counter/chart-geometry"
import {
  classify,
  guardSection,
  type StreamedSections,
} from "@/lib/counter/adapters/types"
import { mapReady, type SectionData } from "@/lib/counter/section-data"
import { reasonLabel, reasonWords } from "@/lib/counter/invoice-reasons"
import { BILL_ITEM_SELECT, billLineWords, billPrice, billQty, billReading, isBoxUnit, type BillItem } from "@/lib/counter/bill-line"
import { loadPacks, type PackOf } from "@/lib/counter/adapters/shown-units"
import { unitWord } from "@/lib/counter/bill-units"
import { plainName } from "@/lib/counter/plain-names"
import { askWords, chargedKeys, heldReasons, isAsked, noChargeAnswers } from "@/lib/counter/no-charge"
import { isPastDueHandled, noticeWords, pastDueKey, type PastDueNotice } from "@/lib/counter/past-due"
import { loadPastDue } from "@/lib/counter/adapters/past-due"
import { shortDay } from "@/lib/counter/when"
import { boughtWords, priceWords } from "@/lib/counter/shown-unit"
import { invoiceStanding } from "@/lib/counter/page-words"
import { PRICED_INVOICE_STATUSES } from "@/lib/invoice-verify"
import { shortStoreName } from "@/lib/checks/names"
import { businessQueryDate } from "@/lib/counter/business-date"
import { vendorHref } from "@/lib/counter/links"
import { MISSING_HISTORY_DAYS, isSupplyItem, missingBills, type UnsureBill } from "@/lib/counter/missing-bills"
import { listWords } from "@/lib/counter/bought-vs-sold-words"
import { loadStoppedSelling } from "@/lib/counter/adapters/stopped-selling"
import { loadNotBuying, type IsNotBuying } from "@/lib/inventory/not-buying"
import { isOperational } from "@/lib/store-lifecycle"
import { logger } from "@/lib/logger"
import type { FigureProps, MListRow, MoneyLine, QueueItem, Row } from "@/components/counter"

/**
 * Invoices — `P.invoices` (`docs/counter/counter-prototype.html:5621`).
 *
 * "A list that ends in a decision, and a review that will not let you approve
 * a gap."
 *
 * Everything below was measured before it was written; the numbers, the
 * queries and the reasoning are in
 * `docs/counter/measurements/2026-08-28-invoices.md`. Four of that document's
 * findings changed what this file computes, and each is restated at the
 * function it changed.
 *
 * ## The two windows, which is the prototype's own division
 *
 * `P.invoices` labels its strip **"Received, 30d"** and its chart
 * `CD.rangeLabel()`. That is not an inconsistency — a received-and-outstanding
 * board is a trailing worklist, and only the SPEND question belongs to the
 * date control. So:
 *
 *   - strip and list  → a fixed trailing 30 days
 *   - spend and products → the reader's range
 *   - documents and the review queue → the whole account
 *
 * It also keeps the page from being blank at its own default. The default
 * preset is `yesterday`; deliveries land on 14 days in 31, so a wholly
 * range-bound invoice page would open empty most mornings.
 */

/** The trailing window the strip and the list are drawn from. */
const RECEIVED_DAYS = 30
/** Rows in the spend-by-product table, and on the phone's list. */
const PRODUCT_ROWS = 8
const PHONE_ROWS = 4
/**
 * How many open items the review queue prints before it stops — the
 * prototype's own three, which is what its landmark sequence is counted on.
 * The meta says "3 of 19", so the queue is a lead rather than the list.
 */
const QUEUE_ITEMS = 3
/** Two amounts read as the same figure (the doubled-line and raw-sum checks). */
const EPSILON = 0.02
/** How near a printed due date has to be before the row is marked. */
const DUE_SOON_DAYS = 7

/**
 * `REJECTED` is its own status. It used to fall through `isStatus` into
 * `MATCHED`, so an invoice an owner had rejected was listed as "Matched" and
 * summed into "Matched and costed". Nothing writes `PENDING` any more (a bill
 * with no store is held as `REVIEW` since #450); an old one reads as `REVIEW`.
 */
export type InvoiceStatusId = "REVIEW" | "APPROVED" | "MATCHED" | "REJECTED"

export interface InvoiceListRow {
  /**
   * Whether this invoice is inside the trailing `RECEIVED_DAYS` window the
   * list is captioned with. `false` on a row pulled in only because it does
   * not reconcile — hidden until the reader filters for exactly those.
   */
  inWindow: boolean
  id: string
  number: string
  vendor: string
  /** Already formatted — "Aug 20". */
  date: string
  /** For sorting and for the search index; not printed. */
  sortKey: string
  total: string
  status: InvoiceStatusId
  /** How many pages of PDF we hold. 0 = no file. */
  hasPdf: boolean
  /** "19 lines", "1 line", "no lines" — already written. */
  lineLabel: string
  /** Null when it reconciles; the signed shortfall when it does not. */
  gap: string | null
  /**
   * The due date the VENDOR printed — "Sep 19" — or "not printed".
   *
   * `Invoice.dueDate` is written by the sync from the extractor's `dueDate`
   * and, until this column, was selected by one query in the whole Counter
   * layer (the detail page's `loadInvoice`) and rendered by nothing.
   */
  due: string
  /**
   * How that date stands against the reader's today: `bad` past it, `warn`
   * inside `DUE_SOON_DAYS` of it, null otherwise and null when none is
   * printed.
   *
   * It is a claim about the DATE and nothing else. Nothing in this schema
   * records a payment, so a `bad` row is past the date the vendor printed —
   * not unpaid. `dueNote` says so on the page.
   */
  dueTone: "bad" | "warn" | null
  /** "past due notice Jan 1" when the vendor emailed one nobody has handled. */
  pastDue: string | null
  /** Lower-cased haystack the client's search box matches against. */
  search: string
  /** The store the invoice was matched to, by name. Null when the store has none on file. */
  store: string | null
  /** Recorded as a credit memo rather than a bill. */
  isReturn: boolean
  /** It does not reconcile and has not been rejected: the "Does not add up" view. */
  openGap: boolean
  /**
   * On the Needs you worklist: an open gap, or it is held in review.
   * The same test `worklistOf` uses, so the chip and the queue count one set.
   */
  needsYou: boolean
  /**
   * The row's status shape, Store checks' glyphs: `off` rejected, `miss` does
   * not reconcile, `open` held in review, `up` a credit memo, `ok` ties out.
   * A rejection outranks a gap (it is the owner's answer to it); otherwise
   * what is wrong outranks what kind of document it is.
   */
  glyph: "miss" | "open" | "ok" | "up" | "off"
}

export interface InvoiceHeadline {
  cells: FigureProps[]
  phoneCells: FigureProps[]
}

export interface InvoiceList {
  rows: InvoiceListRow[]
  /** Toggle counts, in the order the filters draw them. Over the window only. */
  statuses: Array<{ id: InvoiceStatusId; label: string; count: number }>
  /**
   * Every invoice in `rows` whose goods do not tie to what it prints — the
   * strip's "Does not reconcile" figure, made reachable. See `listOf`.
   */
  gapCount: number
  /** How many of those fall outside the window, and so are hidden by default. */
  gapOutsideWindow: number
  windowLabel: string
  /**
   * What the Due column means, and what it does not — see `listOf`. Counted
   * over EVERY invoice on the account, not over this window, because "what is
   * due when" is not a question the trailing thirty days can answer.
   */
  dueNote: string
}

export interface InvoiceSpend {
  chart: ChartSpec
  meta: string
  note: string
}

export interface InvoiceDocuments {
  rows: Row[]
  meta: string
  lead: string
  actions: Array<{ label: string; href: string; primary?: boolean }>
}

export interface InvoiceReview {
  items: QueueItem[]
  money: MoneyLine[]
  meta: string
  note: string
}

export interface ProductRow {
  key: string
  name: string
  /** The ingredient's own name, which finds its photo. */
  rawName: string
  vendor: string
  qty: string
  spend: string
  price: string
  /** "▲ 18%", "flat", "no prior" — already written. */
  moved: string
  /**
   * How the move reads. The prototype's own two marks: a rise is `warn`, a
   * fall is `good` — because this is what an ingredient COST did, and a cost
   * that fell is good news. Null draws the toneless grey tag.
   */
  movedTone: "warn" | "good" | null
}

export interface InvoiceProducts {
  rows: ProductRow[]
  meta: string
  note: string
}

export interface InvoicePhoneQueues {
  /** The same worklist the desk's queue draws, worst first. */
  needsLook: MListRow[]
  settled: MListRow[]
  needsMeta: string
  settledMeta: string
  /** "12 in review · 7 do not reconcile" — the phone's own subtitle. */
  sub: string
  /** Where the button goes: the worst open item, or the list itself. */
  firstHref: string
}

/** One invoice on the Needs you worklist. */
export interface DeskItem {
  key: string
  href: string
  /** `miss` when the figures are wrong, `open` when it only needs a reader. */
  glyph: "miss" | "open"
  vendor: string
  number: string
  /** "Van Nuys · Oct 21" — whichever of the two is known. */
  where: string
  /** One sentence: what is wrong with it. */
  reason: string
  /** What backs the sentence up. */
  detail: string
  total: string
  /** "$212.40 short" when it does not reconcile; null when it does. */
  gap: string | null
  /** The one next step, as the button says it. */
  act: string
  /**
   * Set when the ONLY thing holding the invoice is the store guess (the sync's
   * `low_match_confidence`): the item is then answered in one tap, "Yes,
   * Glendale", or moved with "Different store", without opening the invoice.
   */
  confirmStore: { storeId: string; storeName: string } | null
  /** No store matched the bill: the owner picks one here before anything else. */
  pickStore: boolean
  /**
   * One of two copies of a bill (#555): the other copy's
   * page, whether that one is counted, and whether this one adds up well enough
   * to be counted.
   */
  corrected: { otherHref: string; otherCounted: boolean; canUse: boolean } | null
}

export interface InvoiceDesk {
  /** Every invoice that needs the owner, worst first. Not cut to three. */
  items: DeskItem[]
  /** How many of `items` do not reconcile, and their signed net. */
  broken: number
  brokenNet: string | null
  meta: string
  /** Every store on the account, for "Different store". */
  stores: Array<{ id: string; name: string }>
}

/** One invoice on This week's "What came in" list. */
export interface WeekRow {
  key: string
  href: string
  vendor: string
  /** "#2357698 · 2 lines" or "#43788710 · 5 of 10 lines not linked". */
  note: string
  store: string
  total: string
  status: { tone: "good" | "warn" | "bad" | "off"; label: string }
}

/** Goods on a recent bill at no charge, until someone says whether they came. */
export interface FreeRow {
  key: string
  invoiceId: string
  /** "6 cases of ice cream mix at no charge. Did they arrive?" */
  title: string
  /** "Sysco #145640381, Hollywood, Dec 28." */
  body: string
  /** The bill. */
  href: string
}

/** A bill the vendor has emailed to say is past due, until someone says it is handled. */
export interface PastDueRow {
  key: string
  /** When the newest notice came, ISO: what "It's handled" answers. */
  noticeAt: string
  /** "KEVIDKO says bill #382812 is past due". */
  title: string
  body: string
  /** The bill. */
  href: string
}

/** One vendor whose bills to one store look missing. */
export interface MissingRow {
  key: string
  /** "Hollywood: a bill from Premier Meats looks missing". */
  title: string
  /** "No ground beef bill for 13 days. It usually comes every 4 days." */
  body: string
  /** The vendor's own page. */
  href: string
  vendor: string
}

/** This week: the page's opening sentence and everything under it. */
export interface InvoiceWeek {
  /** "Oct 28 to Nov 3". */
  window: string
  /** The opening sentence, in parts so the client can bold the figures. */
  lede: Array<{ text: string; strong?: boolean }>
  pills: Array<{ tone: "good" | "warn" | "bad"; label: string; href: string }>
  days: Array<{ label: string; rows: WeekRow[] }>
  /** Invoices in the window the list stopped short of. */
  more: number
  /** Lines this week with no ingredient behind them. Null when there are none. */
  unlinked: { lines: number; total: string; top: string } | null
  /** Who was paid, the trailing 30 days, biggest first. */
  vendors: Array<{ name: string; amount: string; share: number }>
  vendorsTotal: string
  /** The Needs you worklist (`deskOf`'s items), carried so one section draws both. */
  needs: DeskItem[]
  /** Its money, for the folded head. */
  needsTotal: string
  /** Food a store always buys that has had no bill for longer than usual (#554). */
  missing: MissingRow[]
  /** Goods at no charge, newest bill first (#572). */
  free: FreeRow[]
  /** Past due notices from the last 30 days, newest first (#586). */
  pastDue: PastDueRow[]
  stores: Array<{ id: string; name: string }>
}

export interface InvoicesSections {
  headline: SectionData<InvoiceHeadline>
  desk: SectionData<InvoiceDesk>
  list: SectionData<InvoiceList>
  spend: SectionData<InvoiceSpend>
  documents: SectionData<InvoiceDocuments>
  review: SectionData<InvoiceReview>
  products: SectionData<InvoiceProducts>
  phoneQueues: SectionData<InvoicePhoneQueues>
  week: SectionData<InvoiceWeek>
}

interface InvoicesInput {
  range: DateRange
  presetId: string
  storeId: string | null
  accountId: string
  /** The reader's today, so the trailing 30 days is theirs and not the server's. */
  today: Date
}

/* -- loading ---------------------------------------------------------- */

interface LoadedLine {
  id: string
  lineNumber: number
  productName: string
  sku: string | null
  canonicalId: string | null
  canonicalName: string | null
  item: BillItem | null
  quantity: number
  unit: string | null
  packSize: number | null
  unitSize: number | null
  unitSizeUom: string | null
  unitPrice: number
  extendedPrice: number
}

interface LoadedInvoice {
  id: string
  number: string
  vendor: string
  /** As the bill prints it: conversions are looked up by it. */
  rawVendor: string
  invoiceDate: Date | null
  /** When it reached us. */
  createdAt: Date
  /** The date printed on the document. Null on the invoices that print none. */
  dueDate: Date | null
  totalAmount: number
  subtotal: number | null
  taxAmount: number | null
  status: InvoiceStatusId
  hasPdf: boolean
  reviewReasons: ReviewReason[]
  /** Lines at no charge that someone has answered for. */
  freeAnswered: ReadonlySet<string>
  /** The vendor's newest past due email about this bill, unless it is handled. */
  pastDue: PastDueNotice | null
  lines: LoadedLine[]
  storeId: string | null
  storeName: string | null
  isReturn: boolean
}

interface ReviewReason {
  kind: string
  message: string
  /** Which extracted lines tripped the rule. Empty when the rule names none. */
  lines: number[]
  otherBillId?: string
  settled?: boolean
}

interface InvoiceData {
  /** The whole account, so the queue and the document panel can be worklists. */
  all: LoadedInvoice[]
  /** The trailing `RECEIVED_DAYS`. */
  received: LoadedInvoice[]
  /** The reader's range. */
  inRange: LoadedInvoice[]
  /** The window before the reader's, same length. Null when there is none. */
  prior: LoadedInvoice[] | null
  rangeLabelText: string
  packOf: PackOf
  /** The reader's today, carried so `listOf` can judge a due date against it. */
  today: Date
  /** Every store on the account, whatever the reader's scope ("Different store"). */
  accountStores: Array<{ id: string; name: string }>
  missing: MissingRow[]
}

function isStatus(v: string): v is InvoiceStatusId {
  return v === "REVIEW" || v === "APPROVED" || v === "MATCHED" || v === "REJECTED"
}

/**
 * `reviewReasons` is `Json?`. Six of this account's twelve REVIEW rows predate
 * the column and hold `null`; the page says so rather than inventing a reason
 * (measurement §7).
 */
function reasonsOf(raw: unknown): ReviewReason[] {
  const out: ReviewReason[] = []
  for (const r of heldReasons(raw)) {
    if (r && typeof r === "object" && "message" in r && typeof r.message === "string") {
      const raw = "lineNumbers" in r ? r.lineNumbers : null
      out.push({
        kind: "kind" in r && typeof r.kind === "string" ? r.kind : "review",
        message: r.message,
        lines: Array.isArray(raw) ? raw.filter((n): n is number => typeof n === "number") : [],
        ...("otherBillId" in r && typeof r.otherBillId === "string" ? { otherBillId: r.otherBillId } : {}),
        ...("settled" in r && r.settled === true ? { settled: true } : {}),
      })
    }
  }
  return out
}

async function loadInvoices(input: InvoicesInput): Promise<InvoiceData> {
  const { accountId, storeId, range, today } = input

  const stores = await getScopedStores(accountId, storeId ?? null)
  const storeIds = stores.map((s) => s.id)
  const packsP = loadPacks(accountId)
  packsP.catch(() => {})
  const everyStore = storeId ? await getScopedStores(accountId, null) : stores

  const habitsP = loadHabits(accountId, today, storeId !== null)

  const rowsP = storeIds.length === 0
    ? []
    : prisma.invoice.findMany({
        where: {
          accountId,
          // A held bill no store matched belongs to no store's view, so it is
          // listed under all stores until someone picks one (#450). Papers set
          // aside without a store stay out.
          ...(storeId
            ? { storeId: { in: storeIds } }
            : { OR: [{ storeId: { in: storeIds } }, { storeId: null, status: { in: ["REVIEW", "PENDING"] } }] }),
        },
        select: {
          id: true,
          storeId: true,
          isReturn: true,
          invoiceNumber: true,
          vendorName: true,
          invoiceDate: true,
          createdAt: true,
          dueDate: true,
          totalAmount: true,
          subtotal: true,
          taxAmount: true,
          status: true,
          pdfBlobPathname: true,
          reviewReasons: true,
          lineItems: {
            select: {
              id: true,
              lineNumber: true,
              productName: true,
              sku: true,
              canonicalIngredientId: true,
              canonicalIngredient: { select: BILL_ITEM_SELECT },
              quantity: true,
              unit: true,
              packSize: true,
              unitSize: true,
              unitSizeUom: true,
              unitPrice: true,
              extendedPrice: true,
            },
          },
        },
        orderBy: { invoiceDate: "desc" },
      })
  const [rows, notices] = await Promise.all([rowsP, storeIds.length === 0 ? new Map<string, PastDueNotice>() : loadPastDue(accountId)])

  /** A copy set aside or a credit is not a bill to pay. */
  const pastDueOf = (r: { status: string; isReturn: boolean | null; vendorName: string; invoiceNumber: string; reviewReasons: unknown }) => {
    const notice = r.status === "REJECTED" || r.isReturn ? undefined : notices.get(pastDueKey(r.vendorName, r.invoiceNumber) ?? "")
    return notice && !isPastDueHandled(r.reviewReasons, notice) ? notice : null
  }

  const storeNames = new Map(stores.map((s) => [s.id, s.name ? shortStoreName(s.name) : null]))

  const all: LoadedInvoice[] = rows.map((r) => ({
    id: r.id,
    storeId: r.storeId,
    storeName: r.storeId ? (storeNames.get(r.storeId) ?? null) : null,
    isReturn: r.isReturn ?? false,
    number: r.invoiceNumber,
    // Normalized HERE and nowhere downstream: the list, the spend chart, the
    // product table and the review queue all read `.vendor`, and a page that
    // merges in one of those four and not the others is worse than one that
    // never merges at all.
    vendor: normalizeVendorName(r.vendorName),
    rawVendor: r.vendorName,
    invoiceDate: r.invoiceDate,
    createdAt: r.createdAt,
    dueDate: r.dueDate,
    totalAmount: r.totalAmount,
    subtotal: r.subtotal,
    taxAmount: r.taxAmount,
    status: isStatus(r.status) ? r.status : "REVIEW",
    hasPdf: r.pdfBlobPathname !== null,
    reviewReasons: reasonsOf(r.reviewReasons),
    freeAnswered: new Set(noChargeAnswers(r.reviewReasons).keys()),
    pastDue: pastDueOf(r),
    lines: r.lineItems.map((l) => ({
      id: l.id,
      lineNumber: l.lineNumber,
      productName: l.productName,
      sku: l.sku,
      canonicalId: l.canonicalIngredientId,
      canonicalName: l.canonicalIngredient?.name ?? null,
      item: l.canonicalIngredient,
      quantity: l.quantity,
      unit: l.unit,
      packSize: l.packSize,
      unitSize: l.unitSize,
      unitSizeUom: l.unitSizeUom,
      unitPrice: l.unitPrice,
      extendedPrice: l.extendedPrice,
    })),
  }))

  const receivedFrom = new Date(today)
  receivedFrom.setDate(receivedFrom.getDate() - RECEIVED_DAYS)

  const within = (list: LoadedInvoice[], r: DateRange) => {
    const { startDate, endDate } = toQueryBounds(r)
    return list.filter(
      // A rejected bill (a second copy, a statement) is not money spent, so
      // neither the spend figure nor what it was spent on may count it.
      (i) =>
        // Nor one with no store yet: no store's spend has it.
        i.status !== "REJECTED" && i.storeId !== null && i.invoiceDate !== null && i.invoiceDate >= startDate && i.invoiceDate <= endDate,
    )
  }

  const priorRange = comparisonRange(range, "prev")

  return {
    all,
    received: all.filter((i) => i.invoiceDate !== null && i.invoiceDate >= receivedFrom),
    inRange: within(all, range),
    prior: priorRange ? within(all, priorRange) : null,
    rangeLabelText: rangeLabel(range, "custom"),
    today,
    packOf: await packsP,
    accountStores: everyStore.map((s) => ({ id: s.id, name: s.name ?? s.id })),
    missing: await missingOf(accountId, all, stores.filter((s) => isOperational(s)), await habitsP, today),
  }
}

/* -- bills that look missing ------------------------------------------ */

interface Habits {
  /** Items that are food or drink. */
  food: ReadonlySet<string>
  /** `storeId|YYYY-MM-DD` marked closed. */
  closed: ReadonlySet<string>
  /** Bills no store has yet, when the page is on one store and did not load them. */
  storeless: UnsureBill[]
  notBuying: IsNotBuying
}

/** What the bills cannot say: which items are food, and which days a store was shut. Null when it could not be read, which hides the reminder and nothing else. */
async function loadHabits(accountId: string, today: Date, oneStore: boolean): Promise<Habits | null> {
  try {
    const since = new Date(businessQueryDate(today).getTime() - MISSING_HISTORY_DAYS * 86_400_000)
    const [items, closures, storeless, notBuying] = await Promise.all([
      prisma.canonicalIngredient.findMany({
        where: { accountId },
        select: { id: true, category: true, _count: { select: { recipeIngredients: true } } },
      }),
      prisma.checkClosure.findMany({
        where: { store: { accountId }, businessDate: { gte: since } },
        select: { storeId: true, businessDate: true },
      }),
      oneStore
        ? prisma.invoice.findMany({
            where: { accountId, storeId: null, isReturn: false, status: { in: ["REVIEW", "PENDING"] } },
            select: { vendorName: true, invoiceDate: true, createdAt: true },
          })
        : [],
      loadNotBuying({ accountId }),
    ])
    return {
      notBuying,
      // An item with no category says nothing about itself, so a recipe has to vouch for it.
      food: new Set(
        items
          .filter((c) => !isSupplyItem(c.category) && (c._count.recipeIngredients > 0 || (c.category !== null && !/^other$/i.test(c.category))))
          .map((c) => c.id),
      ),
      closed: new Set(closures.map((c) => `${c.storeId}|${c.businessDate.toISOString().slice(0, 10)}`)),
      storeless: storeless.map((b) => ({ storeId: null, vendor: normalizeVendorName(b.vendorName), day: utcDay(b.invoiceDate ?? b.createdAt) })),
    }
  } catch (err) {
    logger.error("[invoices] could not read what the stores usually buy", err)
    return null
  }
}

/** Items one row names before it says "and 3 more". */
const MISSING_NAMES = 3

/** `missingBills` over every bill on file. A bill held in Review has arrived, whether or not its store and items are settled; a rejected one or a credit has not. An item the store has stopped selling, or is not buying for now, is not missing a bill (#582). */
async function missingOf(accountId: string, all: LoadedInvoice[], stores: Array<{ id: string; name: string | null }>, habits: Habits | null, today: Date): Promise<MissingRow[]> {
  if (!habits) return []
  const names = new Map(stores.map((s) => [s.id, shortStoreName(s.name ?? s.id)]))
  const live = all.filter((i) => i.status !== "REJECTED" && !i.isReturn)
  const unsure: UnsureBill[] = live
    .filter((i) => i.storeId === null || i.invoiceDate === null || i.lines.length === 0 || i.lines.some(unlinkedLine))
    .map((i) => ({ storeId: i.storeId, vendor: i.vendor, day: utcDay(i.invoiceDate ?? i.createdAt) }))
  const billed = live.flatMap((i) =>
    i.invoiceDate === null || i.storeId === null || !names.has(i.storeId)
      ? []
      : i.lines
          .filter((l) => l.canonicalId !== null && habits.food.has(l.canonicalId) && l.quantity > 0)
          .map((l) => ({ storeId: i.storeId!, ingredientId: l.canonicalId!, item: plainName(l.canonicalName ?? l.productName), vendor: i.vendor, day: utcDay(i.invoiceDate!), late: Math.max(0, Math.round((utcDay(i.createdAt) - utcDay(i.invoiceDate!)) / 86_400_000)) }))
          .filter((b) => !habits.notBuying(b.storeId, b.ingredientId)),
  )
  const found = missingBills({ billed, unsure: [...unsure, ...habits.storeless], closed: habits.closed, today: businessQueryDate(today).getTime() })
  if (found.length === 0) return []

  // One name can be two items on file, one per vendor.
  const itemKey = (storeId: string, name: string) => `${storeId}|${name.toLowerCase()}`
  const idsOf = new Map<string, Set<string>>()
  for (const b of billed) idsOf.set(itemKey(b.storeId, b.item), (idsOf.get(itemKey(b.storeId, b.item)) ?? new Set<string>()).add(b.ingredientId))
  const asked = found.flatMap((m) =>
    m.items.map((x) => {
      const key = itemKey(m.storeId, x.name)
      return { key, storeId: m.storeId, ingredientIds: [...(idsOf.get(key) ?? [])] }
    }),
  )
  const stopped = await loadStoppedSelling({ accountId, asked, today })
  const stillBuying = found
    .map((m) => ({ ...m, items: m.items.filter((x) => !stopped.has(itemKey(m.storeId, x.name))) }))
    .filter((m) => m.items.length > 0)
  return stillBuying.map((m) => {
    const [first] = m.items
    const lower = m.items.map((x) => x.name.toLowerCase())
    const said = lower.length > MISSING_NAMES ? [...lower.slice(0, MISSING_NAMES - 1), `${count(lower.length - MISSING_NAMES + 1)} more items`] : lower
    return {
      key: `${m.storeId}|${m.vendor}`,
      title: `${names.get(m.storeId)}: a bill from ${m.vendor} looks missing`,
      body:
        m.items.length === 1
          ? `No ${first.name.toLowerCase()} bill for ${plural(first.since, "day")}. It usually comes every ${plural(first.every, "day")}.`
          : `No bill for ${listWords(said)}. The longest wait is ${first.name.toLowerCase()}, ${plural(first.since, "day")}; it usually comes every ${plural(first.every, "day")}.`,
      href: vendorHref(m.vendor),
      vendor: m.vendor,
    }
  })
}

/* -- reconciliation --------------------------------------------------- */

/**
 * Whether the lines add up to the document — `tieOut`, the one rule the sync,
 * the invoice page's Approve gate and the vendor pages also read. Cached per
 * invoice because the queue, the desk and the headline all ask.
 */
const tieCache = new WeakMap<LoadedInvoice, TieOut>()
function tieOf(i: LoadedInvoice): TieOut {
  let t = tieCache.get(i)
  if (!t) {
    t = tieOut(i.lines, { subtotal: i.subtotal, taxAmount: i.taxAmount, totalAmount: i.totalAmount })
    tieCache.set(i, t)
  }
  return t
}

/** What the document prints as the goods total, on the reading that ties out best. */
const printedOf = (i: LoadedInvoice) => tieOf(i).reference

/** What the extracted lines say the goods came to, fee rows placed as the tie-out placed them. */
const goodsOf = (i: LoadedInvoice) => tieOf(i).goods

const gapOf = (i: LoadedInvoice) => tieOf(i).gap
const reconciles = (i: LoadedInvoice) => tieOf(i).reconciles
/**
 * Still on the worklist for its gap: it does not reconcile and the owner has
 * not rejected it. A rejected invoice is a decision already made, so its gap
 * is shown on the row but no longer asks for anything; without this, Reject
 * (the invoice page's own way out) left it at the top of Needs you for good.
 */
const openGap = (i: LoadedInvoice) => !reconciles(i) && i.status !== "REJECTED"

const sum = (list: LoadedInvoice[]) => list.reduce((t, i) => t + i.totalAmount, 0)

/* -- vendors ---------------------------------------------------------- */

/**
 * Ten vendor names, seven vendors — and the merge happens once, at the load
 * boundary above, so every figure on this page counts a supplier the same way.
 *
 * This file used to carry its own key, `name.toUpperCase().replace(/[^A-Z]/g,
 * "")`, with a comment arguing that "Sysco Los Angeles, Inc." must NOT merge
 * into "Sysco" because a casing heuristic cannot tell a spelling from a
 * different company. The argument was right and the conclusion was wrong: the
 * answer is not a cleverer heuristic, it is to stop guessing. `normalizeVendorName`
 * is a curated alias table — a human decided that those two strings are one
 * legal entity, and that "Premier Deli Services, Inc." is not Premier Meats.
 *
 * (The old key was also never called. The page grouped on the raw string, so
 * it reported Sysco at $104,038 when Sysco is $155,430.)
 */

/* -- sections --------------------------------------------------------- */

const D = (d: Date) =>
  d.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" })

/**
 * Whole days from the reader's today to a printed due date.
 *
 * Both sides are reduced to a UTC calendar day before subtracting, which is
 * the zone `Invoice.dueDate` is stored in (`@db.Date`, so Prisma hands back
 * UTC midnight) and the zone `D` prints it in. Comparing the raw instants
 * instead would make a date "overdue" for the last hours of the day it is due,
 * because `today` carries a time of day and a `@db.Date` does not.
 */
function daysUntil(due: Date, today: Date): number {
  const a = Date.UTC(due.getUTCFullYear(), due.getUTCMonth(), due.getUTCDate())
  const b = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate())
  return Math.round((a - b) / 86_400_000)
}

/**
 * How a printed due date stands against today.
 *
 * `bad` is past the printed date; `warn` is today or inside `DUE_SOON_DAYS`.
 * Neither says anything about payment — this product records none — and the
 * list's note carries that sentence so the colour cannot be read as one.
 */
function dueToneOf(due: Date | null, today: Date): "bad" | "warn" | null {
  if (due === null) return null
  const days = daysUntil(due, today)
  if (days < 0) return "bad"
  return days <= DUE_SOON_DAYS ? "warn" : null
}

function headlineOf(d: InvoiceData): InvoiceHeadline {
  // As the spend on every other page: a refused or duplicate copy is not a bill.
  const received = d.received.filter((i) => i.status !== "REJECTED" && i.storeId !== null)
  const inReview = d.all.filter((i) => i.status === "REVIEW")
  // MATCHED and APPROVED both feed ingredient costs (`PRICED_INVOICE_STATUSES`);
  // counting MATCHED alone left every owner-approved invoice out of "costed".
  const costed = received.filter((i) => (PRICED_INVOICE_STATUSES as readonly string[]).includes(i.status))
  const broken = d.all.filter(openGap)
  // The SIGNED net, not the sum of magnitudes. Five invoices are short and two
  // are over; summing the absolutes gives $4,390 while the section's own
  // statement below totals $3,974, and one page must not print two figures for
  // one thing. The statement's is the one that reconciles, so this reads it.
  const net = broken.reduce((t, i) => t + gapOf(i), 0)
  const withPdf = d.all.filter((i) => i.hasPdf).length

  // Every other cell in this strip is the trailing 30 days. This one is the
  // whole account on purpose — an open worklist that expired with the window
  // would tell an owner the six invoices older than a month had been dealt
  // with. Two windows in one strip is exactly the defect this rebuild keeps
  // finding, so the cell says which one it is rather than leaving it to be
  // inferred from the cell beside it.
  const reviewCell: FigureProps = {
    label: "In review",
    value: money(sum(inReview)),
    delta: `${count(inReview.length)} open, all time`,
    deltaTone: inReview.length > 0 ? "is-down" : "is-flat",
  }
  const receivedCell: FigureProps = {
    label: `Received, ${RECEIVED_DAYS}d`,
    value: money(sum(received)),
    delta: plural(received.length, "invoice"),
    deltaTone: "is-flat",
  }

  return {
    cells: [
      receivedCell,
      {
        // NOT "Posted to COGS". Nothing in this schema records an accounting
        // post; MATCHED is what the sync writes when no sanity rule tripped,
        // and it is the terminal state rather than a step before APPROVED
        // (measurement §7).
        label: "Matched and costed",
        value: money(sum(costed)),
        delta: `${count(costed.length)} of ${count(received.length)}`,
        deltaTone: "is-flat",
      },
      reviewCell,
      {
        label: "Does not reconcile",
        value: count(broken.length),
        delta:
          broken.length === 0
            ? "every invoice ties out"
            : broken.length === 1
              ? broken[0].number
              : `${money(Math.abs(net))} ${net < 0 ? "short" : "over"} in all`,
        deltaTone: broken.length > 0 ? "is-down" : "is-flat",
      },
      {
        label: "PDF on file",
        value: `${count(withPdf)} of ${count(d.all.length)}`,
        delta:
          withPdf === d.all.length
            ? "every one is checkable"
            : `${count(d.all.length - withPdf)} cannot be verified`,
        deltaTone: withPdf === d.all.length ? "is-flat" : "is-down",
      },
    ],
    phoneCells: [reviewCell, receivedCell],
  }
}

const STATUS_LABEL: Record<InvoiceStatusId, string> = {
  REVIEW: "In review",
  APPROVED: "Approved",
  MATCHED: "Matched",
  REJECTED: "Rejected",
}

/**
 * THE LIST, AND THE SEVEN INVOICES IT USED TO HAVE NO ROUTE TO.
 *
 * The strip's "Does not reconcile" cell counts `d.all` — every invoice on the
 * account, with no date bound. This table was built from `d.received`, the
 * trailing thirty days. So the page could say "7 · $3,974 short in all" and
 * then offer no way to open any of them: not one filter chip (the three are
 * REVIEW/APPROVED/MATCHED, a different axis entirely), and not the table,
 * which cannot show an invoice older than its window. Measured on the live
 * account, the Reconciles column read ✓ on all thirty-five rows under a strip
 * cell naming seven that do not.
 *
 * A figure that names a problem has to be reachable, so the rows a reader can
 * filter to now include every non-reconciling invoice, whatever its date. They
 * are marked `inWindow: false` and stay hidden until the reader asks for them,
 * because a list captioned "last 30 days" must not quietly grow a March
 * invoice into its default view.
 */
function listOf(d: InvoiceData): InvoiceList {
  const receivedIds = new Set(d.received.map((i) => i.id))
  // Older invoices still open on the worklist — short, over, or held in review
  // — so every view that names a worklist figure can reach all of it.
  const strays = d.all.filter((i) => (openGap(i) || i.status === "REVIEW") && !receivedIds.has(i.id))

  const source: ReadonlyArray<{ i: LoadedInvoice; inWindow: boolean }> = [
    ...d.received.map((i) => ({ i, inWindow: true })),
    ...strays.map((i) => ({ i, inWindow: false })),
  ]

  const rows: InvoiceListRow[] = source.map(({ i, inWindow }) => {
    const gap = reconciles(i) ? null : gapOf(i)
    return {
      inWindow,
      id: i.id,
      number: i.number,
      vendor: i.vendor,
      date: i.invoiceDate ? D(i.invoiceDate) : "no date",
      sortKey: i.invoiceDate ? i.invoiceDate.toISOString() : "",
      total: money(i.totalAmount, { cents: true }),
      status: i.status,
      hasPdf: i.hasPdf,
      lineLabel:
        i.lines.length === 0
          ? "no lines"
          : `${i.lines.length} line${i.lines.length === 1 ? "" : "s"}`,
      gap:
        gap === null
          ? null
          : `${money(Math.abs(gap), { cents: true })} ${gap < 0 ? "short" : "over"}`,
      due: i.dueDate ? D(i.dueDate) : "not printed",
      dueTone: dueToneOf(i.dueDate, d.today),
      pastDue: i.pastDue ? `past due notice ${shortDay(i.pastDue.at)}` : null,
      search: `${i.number} ${i.vendor} ${i.storeName ?? ""} ${i.lines.map((l) => l.productName).join(" ")}`.toLowerCase(),
      store: i.storeName,
      isReturn: i.isReturn,
      openGap: openGap(i),
      needsYou: openGap(i) || i.status === "REVIEW",
      glyph:
        i.status === "REJECTED"
          ? "off"
          : gap !== null
            ? "miss"
            : i.status === "REVIEW"
              ? "open"
              : i.isReturn
                ? "up"
                : "ok",
    }
  })

  // Newest first across both sources — concatenating would park every stray
  // at the bottom in date order of its own, which is not an order.
  rows.sort((a, b) => b.sortKey.localeCompare(a.sortKey))

  const statuses = (["REVIEW", "APPROVED", "MATCHED", "REJECTED"] as const).map((id) => ({
    id,
    // Counted over the WINDOW, like the chips have always been: these three
    // say how the last thirty days are made up, and a stray from March is not
    // part of that answer.
    label: STATUS_LABEL[id],
    count: rows.filter((r) => r.inWindow && r.status === id).length,
  }))

  return {
    rows,
    statuses,
    // The strip's own figure, and the part of it this window cannot show —
    // which is what makes the chip worth pressing rather than a duplicate of
    // the Reconciles column.
    gapCount: rows.filter((r) => r.openGap).length,
    gapOutsideWindow: strays.filter(openGap).length,
    windowLabel: `last ${RECEIVED_DAYS} days`,
    dueNote: dueNoteOf(d),
  }
}

/**
 * What the Due column is, counted over every invoice on the account.
 *
 * Two things have to be said and only one of them is a number.
 *
 * The number is over `d.all`, not over the window the table draws, and says
 * so: an invoice that went past its printed date two months ago is exactly the
 * one an owner wants counted, and the trailing thirty days is where it is
 * least likely to be. That is the same argument the "Does not reconcile" chip
 * won — a figure that names a problem has to be counted over the population
 * the problem lives in.
 *
 * `d.all` is every invoice THIS PAGE LOADED, which is not the same set as
 * "every invoice on the account": `loadInvoices` scopes it to the stores in
 * `getScopedStores(accountId, storeId)`, so a selected store narrows it and an
 * invoice no store matched is outside it either way. The sentence therefore
 * says "this page holds" rather than "the account has", because that is the
 * set the number is actually over.
 *
 * The other is that **nothing here records that an invoice was PAID.**
 * `Invoice.status` is PENDING / MATCHED / REVIEW / APPROVED / REJECTED, which
 * is how far the EXTRACTION got and whether a human agreed with it; the
 * invoice carries no paid flag and no settlement date, and no other model in
 * the schema holds an accounts-payable record. (`OtterDailySummary.paymentMethod`
 * is how a GUEST paid for an order — the other side of the business entirely.)
 * So a date in the past means the date is in the past. Left unsaid, a red Due
 * column reads as an unpaid bill, and this product cannot know that.
 */
function dueNoteOf(d: InvoiceData): string {
  const printed = d.all.filter((i) => i.dueDate !== null)
  const past = printed.filter((i) => daysUntil(i.dueDate!, d.today) < 0).length
  const soon = printed.filter((i) => {
    const days = daysUntil(i.dueDate!, d.today)
    return days >= 0 && days <= DUE_SOON_DAYS
  }).length
  const none = d.all.length - printed.length

  return (
    `The due date is the one the vendor printed. Of all ${plural(d.all.length, "invoice")} here, ` +
    `${count(past)} ${pluralWord(past, "is", "are")} past it, ` +
    `${count(soon)} ${pluralWord(soon, "is", "are")} due in the next ${DUE_SOON_DAYS} days ` +
    `and ${count(none)} ${pluralWord(none, "has", "have")} none. ` +
    `Payments aren't tracked here, so past due does not mean unpaid. ` +
    `A past due notice is the vendor's own email saying they are still waiting.`
  )
}

function spendOf(d: InvoiceData): InvoiceSpend {
  const byDay = new Map<string, number>()
  for (const i of d.inRange) {
    if (!i.invoiceDate) continue
    const k = i.invoiceDate.toISOString().slice(0, 10)
    byDay.set(k, (byDay.get(k) ?? 0) + i.totalAmount)
  }

  const days = [...byDay.keys()].sort()
  const delivered = days.length

  return {
    chart: {
      type: "bars",
      h: 140,
      zero: true,
      labels: days.map((k) => D(new Date(`${k}T00:00:00Z`))),
      series: [{ name: "Invoiced", color: "var(--ink)", data: days.map((k) => byDay.get(k) ?? 0) }],
      alt: "Invoiced spend by delivery day",
    },
    meta: `${d.rangeLabelText} · hover for the day`,
    // Deliveries land on 14 days in 31 (measurement §7). A bar per CALENDAR
    // day would draw seventeen empty columns and read as seventeen days with
    // no spend; a bar per DELIVERY day is what actually happened.
    note:
      `One bar for each day a delivery came, ${count(delivered)} in these dates. Days with no delivery are left out.`,
  }
}

function documentsOf(d: InvoiceData): InvoiceDocuments {
  // A rejected bill is a second copy or a statement: set aside, not unread.
  const live = d.all.filter((i) => i.status !== "REJECTED")
  const held = live.filter((i) => i.hasPdf)
  const noFile = live.length - held.length
  const unread = live.filter((i) => i.hasPdf && i.lines.length === 0)

  return {
    rows: [
      {
        key: "read",
        cells: {
          held: { v: "Read into lines", cls: "held" },
          n: count(held.length - unread.length),
          do: "Open it beside the lines and check",
        },
      },
      {
        key: "unread",
        cells: {
          held: { v: "On file, not read", cls: "held is-none" },
          n: count(unread.length),
          do:
            unread.length === 0
              ? "Nothing to read again"
              : `Read again: ${unread.map((i) => i.number).join(", ")}`,
        },
      },
      {
        key: "none",
        cells: {
          held: { v: "No file", cls: "held is-none" },
          n: count(noFile),
          do: noFile === 0 ? "None missing" : "The PDF is in the original email",
        },
      },
    ],
    meta: `${count(held.length)} of ${count(live.length)} have the PDF`,
    // The prototype's argument, kept; its subject, replaced. It was written
    // for an account where 3 of 34 predated object storage. Here the file is
    // held for every one of them, and the custody gap that IS real is the
    // invoice we hold and never read (measurement §6).
    lead:
      (noFile === 0
        ? `Every invoice here has its PDF. `
        : `${plural(noFile, "invoice")} ${pluralWord(noFile, "has", "have")} no PDF, so ${pluralWord(noFile, "its", "their")} lines can't be checked. `) +
      (unread.length === 0
        ? `All of the PDFs were read.`
        : `${count(unread.length)} ${pluralWord(unread.length, "was", "were")} never read into lines, so food cost is missing what ${pluralWord(unread.length, "it", "they")} bought.`),
    // ONE button, as the prototype draws it. It goes to the document that was
    // never read when there is one, because that is the only thing on this
    // panel a reader can act on; with nothing to re-read it goes to where the
    // goods landed instead.
    actions: [
      unread.length > 0
        ? { label: `Open ${unread[0].number}`, href: `/dashboard/invoices/${unread[0].id}` }
        : { label: "Where the goods landed", href: "/dashboard/cogs" },
    ],
  }
}

/**
 * The worklist, and it is not the same list as `status = REVIEW`.
 *
 * Two invoices that no rule ever flagged are the two largest errors in the
 * account — a credit memo whose single return was extracted twice
 * (−$2,691.45 counted as −$5,382.90) and a $1,474.06 invoice with a header and
 * zero lines. Both are `MATCHED`. The queue is ordered by what the mistake is
 * WORTH, so those two lead it and the pack-shape warnings follow
 * (measurement §2, §8).
 */
function reviewOf(d: InvoiceData): InvoiceReview {
  interface Candidate {
    key: string
    weight: number
    item: QueueItem
  }
  const candidates: Candidate[] = []

  for (const i of d.all.filter(openGap)) {
    const gap = gapOf(i)
    const doubled =
      i.lines.length === 2 &&
      Math.abs(gap - printedOf(i)) < EPSILON &&
      i.lines[0].productName.startsWith(i.lines[1].productName.slice(0, 20))
    candidates.push({
      key: i.id,
      weight: Math.abs(gap),
      item: {
        key: i.id,
        tone: "bad",
        lead: money(Math.abs(gap)),
        unit: gap < 0 ? "short" : "over",
        title: `${i.number} · ${i.vendor}`,
        body:
          i.lines.length === 0
            ? `The document is on file and no lines were read from it. ${money(printedOf(i), { cents: true })} of goods ` +
              `is in the invoice total and in nothing that costs a plate.`
            : doubled
              ? `The two lines read ${money(i.lines[0].extendedPrice, { cents: true })} each — ` +
                `${money(goodsOf(i), { cents: true })} together — against a printed ` +
                `${money(printedOf(i), { cents: true })}. One return, extracted twice: anything reading lines ` +
                `rather than the total sees double the credit.`
              : `${plural(i.lines.length, "line")} ${pluralWord(i.lines.length, "comes", "come")} to ` +
                `${money(goodsOf(i), { cents: true })} against a printed ` +
                `${money(printedOf(i), { cents: true })}. Delivery charges are already excluded.`,
        act: "Open the document",
        href: `/dashboard/invoices/${i.id}`,
      },
    })
  }

  for (const i of d.all.filter((x) => x.status === "REVIEW")) {
    const reason = i.reviewReasons[0]
    // The lead figure says WHERE, not how much, and that is the prototype's
    // own choice (`lead: 'L' + l[0]`). A pack shape read wrong does not move
    // the invoice total by a cent, so leading with $2,646 would put the
    // invoice's whole value behind a red flag that is not about its value.
    // It is weighed for ORDER by the invoice's size, because a mis-priced
    // line on a big invoice distorts more.
    const at = reason?.lines[0]
    candidates.push({
      key: `r-${i.id}`,
      weight: Math.abs(i.totalAmount) / 100,
      item: {
        key: `r-${i.id}`,
        tone: "warn",
        lead: at === undefined ? String(i.lines.length) : `L${at}`,
        unit: at === undefined ? "lines" : reason!.kind.replace(/_/g, " "),
        title: `${i.number} · ${i.vendor}`,
        body:
          reason?.message ??
          `Held for review before the sync recorded why. It reconciles and it has its file; ` +
            `what it needs is a reader, not a fix.`,
        act: "Check against the page",
        href: `/dashboard/invoices/${i.id}`,
      },
    })
  }

  candidates.sort((a, b) => b.weight - a.weight)
  const shown = candidates.slice(0, QUEUE_ITEMS)

  const goods = d.all.reduce((t, i) => t + goodsOf(i), 0)
  const charges = d.all.reduce(
    (t, i) => t + i.lines.filter((_, n) => tieOf(i).outside.has(n)).reduce((s, l) => s + l.extendedPrice, 0),
    0,
  )
  const printed = d.all.reduce((t, i) => t + printedOf(i), 0)
  const ok = d.all.filter(reconciles).length

  return {
    items: shown.map((c) => c.item),
    // THREE lines with the third the total, which is what `money()` draws here
    // (`counter-prototype.html:5674`) and what the landmark sequence counts.
    // The charge rows are named in the first label and quantified in the note
    // rather than given a line of their own.
    money: [
      { label: "Goods, as extracted", value: money(goods, { cents: true }) },
      { label: "Printed on the invoices", value: money(printed, { cents: true }) },
      {
        label: "Left unexplained",
        value: money(goods - printed, { cents: true }),
        tone: Math.abs(goods - printed) < 1 ? "good" : "bad",
        total: true,
      },
    ],
    meta:
      candidates.length > QUEUE_ITEMS
        ? `${count(shown.length)} of ${count(candidates.length)} · worst first`
        : `${count(candidates.length)} open`,
    note:
      `${count(ok)} of ${count(d.all.length)} invoices tie out to within a dollar once delivery, ` +
      `fuel and tax rows are placed on the side of the subtotal they belong. Checked without that rule the count ` +
      `is ${count(d.all.filter((i) => Math.abs(i.lines.reduce((t, l) => t + l.extendedPrice, 0) - printedOf(i)) < EPSILON).length)}, ` +
      `and the difference is invoices that were never wrong. ` +
      `Of the ${count(d.all.length - ok)} that remain, ` +
      `${count(d.all.filter((i) => !reconciles(i) && gapOf(i) < 0).length)} read short and ` +
      `${count(d.all.filter((i) => !reconciles(i) && gapOf(i) > 0).length)} read over, so they partly ` +
      `cancel — the total above is the net, and there is more error than that in the file. ` +
      `${money(charges, { cents: true })} of delivery and tax rows is off the goods side before ` +
      `any of this is counted.`,
  }
}

/**
 * The Needs you worklist: every invoice `reviewOf` would queue, not three.
 *
 * Same two sources and the same order as `reviewOf` — what the mistake is
 * worth first, then held invoices weighed by their size — so the desk and the
 * phone agree on what is worst. An invoice that is both short AND held in
 * review is listed once, under its gap, because the gap is the part that
 * blocks approval.
 */
function deskOf(d: InvoiceData): InvoiceDesk {
  const where = (i: LoadedInvoice) =>
    [i.storeName, i.invoiceDate ? D(i.invoiceDate) : null]
      .filter(Boolean)
      .join(" · ") || "no store, no date"

  const ranked: Array<{ weight: number; item: DeskItem }> = []
  const broken = d.all.filter(openGap)
  const brokenIds = new Set(broken.map((i) => i.id))

  for (const i of broken) {
    const gap = gapOf(i)
    const off = `${money(Math.abs(gap), { cents: true })} ${gap < 0 ? "short" : "over"}`
    const doubled =
      i.lines.length === 2 &&
      Math.abs(gap - printedOf(i)) < EPSILON &&
      i.lines[0].productName.startsWith(i.lines[1].productName.slice(0, 20))
    ranked.push({
      weight: Math.abs(gap),
      item: {
        key: i.id,
        href: `/dashboard/invoices/${i.id}`,
        glyph: "miss",
        vendor: i.vendor,
        number: i.number,
        where: where(i),
        reason:
          i.lines.length === 0
            ? "No lines were read from the PDF."
            : doubled
              ? "One return was read twice."
              : `The lines are ${off} of the bill's ${i.subtotal === null ? "total" : "subtotal"}.`,
        detail:
          i.lines.length === 0
            ? `Food cost is missing ${money(printedOf(i), { cents: true })} of goods.`
            : `${plural(i.lines.length, "line")} ${pluralWord(i.lines.length, "comes", "come")} to ` +
              `${money(goodsOf(i), { cents: true })}. The bill says ${money(printedOf(i), { cents: true })}. ` +
              `Delivery and tax are already left out.`,
        total: money(i.totalAmount, { cents: true }),
        gap: off,
        act: "Open and fix",
        confirmStore: null,
        pickStore: i.storeId === null,
        corrected: null,
      },
    })
  }

  for (const i of d.all.filter((x) => x.status === "REVIEW" && !brokenIds.has(x.id))) {
    const reason = i.reviewReasons[0]
    // Held only because the address half-matched a store: that is a yes/no
    // question, so it is asked as one.
    const storeOnly =
      i.storeId !== null &&
      i.storeName !== null &&
      i.reviewReasons.length > 0 &&
      i.reviewReasons.every((r) => r.kind === "low_match_confidence")
    const store = storeOnly ? i.storeName : null
    const said = reason ? reasonWords(reason, i.storeName) : null
    const goods = i.lines.filter((l) => !isFeeRow(l) && l.extendedPrice !== 0)
    ranked.push({
      weight: Math.abs(i.totalAmount) / 100,
      item: {
        key: i.id,
        href: `/dashboard/invoices/${i.id}`,
        glyph: "open",
        vendor: i.vendor,
        number: i.number,
        where: where(i),
        reason: store
          ? `Is this ${store}?`
          : said
            ? `${said.title}${said.title.endsWith("?") ? "" : "."}`
            : "It was held before we kept the reason.",
        detail: store
          ? `${goods.length > 0 ? `${goodsSummary(goods, i, d.packOf)}. ` : ""}${said!.body}`
          : (said?.body ??
            (i.hasPdf
              ? "The lines add up and the PDF is here. It needs a look, not a fix."
              : "The lines add up, but there is no PDF. It needs a look, not a fix.")),
        total: money(i.totalAmount, { cents: true }),
        gap: null,
        act: "Check it",
        confirmStore: store && i.storeId ? { storeId: i.storeId, storeName: store } : null,
        pickStore: i.storeId === null,
        corrected: null,
      },
    })
  }

  // Which copy of a bill counts is the owner's to say. Asked for each new copy
  // while another is counted, and once per bill when none of them is.
  const linked = d.all.map((i) => ({ id: i.id, reasons: i.reviewReasons, invoice: i }))
  const isCorrection = (i: LoadedInvoice) => i.reviewReasons.some((r) => r.kind === "corrected_bill")
  const waiting = d.all.filter((i) => i.status === "REJECTED" && i.reviewReasons.some(asksWhichCopy))
  const asked = new Set<string>()
  for (const i of [...waiting.filter(isCorrection), ...waiting.filter((x) => !isCorrection(x))]) {
    const copies = copiesOf(i.id, linked).map((c) => c.invoice)
    const counted = copies.find((c) => c.status !== "REJECTED")
    const other = counted ?? copies[0]
    if (!other || (counted ? !isCorrection(i) : asked.has(i.id))) continue
    for (const c of copies) asked.add(c.id)
    const says = (x: LoadedInvoice) => money(x.totalAmount, { cents: true })
    ranked.push({
      weight: counted ? Math.abs(i.totalAmount - counted.totalAmount) : Math.abs(i.totalAmount),
      item: {
        key: i.id,
        href: `/dashboard/invoices/${i.id}`,
        glyph: "open",
        vendor: i.vendor,
        number: i.number,
        where: where(i),
        reason: counted ? "A corrected copy of this bill came. The total changed." : "Two copies of this bill are here and neither is counted.",
        detail: (i.reviewReasons.some((r) => r.kind === "new_sender") ? `${reasonLabel("new_sender")}. Check with the vendor first. ` : "") + (counted
          ? `The copy we count says ${says(counted)}. This one says ${says(i)} and is not counted.`
          : `This one says ${says(i)}. The other says ${says(other)}.`),
        total: money(i.totalAmount, { cents: true }),
        gap: null,
        act: "Open this one",
        confirmStore: null,
        pickStore: false,
        corrected: { otherHref: `/dashboard/invoices/${other.id}`, otherCounted: !!counted, canUse: reconciles(i) },
      },
    })
  }

  ranked.sort((a, b) => b.weight - a.weight)
  const net = broken.reduce((t, i) => t + gapOf(i), 0)

  return {
    items: ranked.map((r) => r.item),
    broken: broken.length,
    brokenNet: broken.length === 0 ? null : `${money(Math.abs(net), { cents: true })} ${net < 0 ? "short" : "over"}`,
    meta:
      ranked.length === 0
        ? "nothing waiting"
        : `${count(ranked.length)} waiting · biggest money first`,
    stores: d.accountStores.map((s) => ({ id: s.id, name: shortStoreName(s.name) })),
  }
}

/** Goods at no charge on the trailing month's bills: an older one is past asking about. */
function freeOf(d: InvoiceData): FreeRow[] {
  const recent = d.received.filter((i) => i.status !== "REJECTED" && !i.isReturn)
  if (!recent.some((i) => i.lines.some((l) => l.quantity > 0 && l.extendedPrice === 0))) return []
  const charged = chargedKeys(
    d.all.filter((i) => i.status !== "REJECTED").flatMap((i) => i.lines.map((l) => ({ vendorName: i.rawVendor, sku: l.sku, extendedPrice: l.extendedPrice }))),
  )
  return recent
    .toSorted((a, b) => b.invoiceDate!.getTime() - a.invoiceDate!.getTime())
    .flatMap((i) =>
      i.lines
        .filter((l) => !i.freeAnswered.has(l.id) && isAsked(i.rawVendor, l, charged))
        .map((l) => ({
          key: l.id,
          invoiceId: i.id,
          title: askWords(wordsOf(l, i, d.packOf).qty, plainName(l.canonicalName ?? l.productName)),
          body: `${i.vendor} #${i.number}, ${i.storeName ?? "no store"}, ${D(i.invoiceDate!)}.`,
          href: `/dashboard/invoices/${i.id}`,
        })),
    )
}

/** Bills the vendor says are past due. An older notice has most likely been settled since; it stays on the bill. */
function pastDueRowsOf(d: InvoiceData): PastDueRow[] {
  const since = d.today.getTime() - RECEIVED_DAYS * 86_400_000
  return d.all
    .flatMap((i) => (i.pastDue && i.pastDue.at.getTime() >= since ? [{ i, notice: i.pastDue }] : []))
    .toSorted((a, b) => b.notice.at.getTime() - a.notice.at.getTime())
    .map(({ i, notice }) => ({
      key: i.id,
      noticeAt: notice.at.toISOString(),
      title: `${i.vendor} says bill #${i.number} is past due`,
      body:
        `${i.storeName ?? "No store"}, ${money(i.totalAmount, { cents: true })}${i.dueDate ? `, due ${D(i.dueDate)}` : ""}. ` +
        `${noticeWords(notice)} Payments aren't tracked here, so check if it was paid.`,
      href: `/dashboard/invoices/${i.id}`,
    }))
}

/** One line as a person says it, unless the sync doubted that line's figures. */
function wordsOf(l: LoadedLine, i: LoadedInvoice, packOf: PackOf) {
  return billLineWords(l, readingOf(l, i), packFor(l, packOf))
}

const readingOf = (l: LoadedLine, i: LoadedInvoice) =>
  i.reviewReasons.some((r) => r.lines.includes(l.lineNumber)) ? null : billReading(l, i.rawVendor, l.item)

const packFor = (l: LoadedLine, packOf: PackOf) =>
  l.canonicalId && l.canonicalName && l.item?.recipeUnit
    ? packOf({ id: l.canonicalId, name: l.canonicalName, recipeUnit: l.item.recipeUnit })
    : null

/** "6 cases of ground beef at $295.00 a case and 2 more lines": the biggest line, said plainly. */
function goodsSummary(lines: LoadedLine[], i: LoadedInvoice, packOf: PackOf): string {
  const top = [...lines].sort((a, b) => Math.abs(b.extendedPrice) - Math.abs(a.extendedPrice))[0]
  const what = plainName(top.canonicalName ?? top.productName).toLowerCase()
  const words = wordsOf(top, i, packOf)
  const rest = lines.length > 1 ? ` and ${plural(lines.length - 1, "more line")}` : ""
  return `${words.qty}${/[a-z]$/i.test(words.qty) ? " of" : ""} ${what} at ${words.price}${rest}`
}

/* -- this week -------------------------------------------------------- */

/** Days the This week list covers, today included. */
const WEEK_DAYS = 7
/** Rows "What came in" prints before it hands over to All invoices. */
const WEEK_ROWS = 10
/** Vendors the "Who you paid" bars print. */
const VENDOR_ROWS = 6

const utcDay = (d: Date) => Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())

/** A line that is goods (not a fee row, not a $0 line) and has no ingredient behind it. */
const unlinkedLine = (l: LoadedLine) => l.canonicalId === null && !isFeeRow(l) && l.extendedPrice !== 0

/**
 * This week — the page's opening sentence, the invoices that came in by day,
 * and who was paid.
 *
 * Invoices now mostly check themselves (the sync ties each one out and only
 * holds what it cannot settle), so the page opens on what happened rather
 * than on a strip of counts. "Checked" is what the sync or the owner settled
 * that also ties out; "need you" is the Needs you worklist itself
 * (`deskOf`), so the sentence and the list under it can never disagree.
 *
 * The one thing a "checked" invoice can still hide is a line with no
 * ingredient behind it: the invoice is in spend, but that money reaches no
 * food cost. Those lines are counted here (goods only; fee rows and $0 lines
 * are not ingredients) and sent to the Ingredients review inbox, which is
 * where a line is linked.
 */
function weekOf(d: InvoiceData): InvoiceWeek {
  // The reader's LA calendar day, not the UTC day of the instant: after
  // 4-5pm in LA the UTC day is already tomorrow.
  const end = businessQueryDate(d.today).getTime()
  const start = end - (WEEK_DAYS - 1) * 86_400_000
  const inWeek = d.all.filter(
    (i) => i.invoiceDate !== null && utcDay(i.invoiceDate) >= start && utcDay(i.invoiceDate) <= end,
  )
  const live = inWeek.filter((i) => i.status !== "REJECTED")
  const desk = deskOf(d)
  const needIds = new Set(desk.items.map((x) => x.key))
  // Settled (by the sync or the owner) and tying out. PENDING is not settled.
  const isChecked = (i: LoadedInvoice) =>
    (i.status === "MATCHED" || i.status === "APPROVED") && !needIds.has(i.id) && !openGap(i)
  const checked = live.filter(isChecked)
  const needsThisWeek = inWeek.filter((i) => needIds.has(i.id)).length
  const needsEarlier = desk.items.length - needsThisWeek
  const needTotal = d.all.filter((i) => needIds.has(i.id)).reduce((t, i) => t + i.totalAmount, 0)

  const unlinkedLines = live.flatMap((i) => i.lines.filter(unlinkedLine))
  const unlinkedTotal = unlinkedLines.reduce((t, l) => t + l.extendedPrice, 0)
  // Biggest spellings first, merged on the printed name so "CONT BAGASSE PF"
  // on three invoices is one figure.
  const byName = new Map<string, number>()
  for (const l of unlinkedLines) {
    const k = l.productName.trim()
    byName.set(k, (byName.get(k) ?? 0) + l.extendedPrice)
  }
  const top = [...byName.entries()]
    .sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]))
    .slice(0, 3)
    .map(([n, v]) => `${titleCase(n.toLowerCase())} ${money(v, { cents: true })}`)
    .join(", ")

  const pastDue = pastDueRowsOf(d)

  const lede: InvoiceWeek["lede"] = []
  if (live.length === 0) {
    lede.push({ text: "No invoices came in this week." })
  } else {
    lede.push({
      text: `${plural(live.length, "invoice")} came in this week for ${money(sum(live.filter((i) => i.storeId !== null)), { cents: true })}.`,
      strong: true,
    })
    const counted = unlinkedLines.length === 0 ? " checked and counted in food cost." : " checked."
    lede.push({
      text:
        checked.length === live.length
          ? ` Every one is${counted}`
          : ` ${count(checked.length)} ${checked.length === 1 ? "is" : "are"}${counted}`,
    })
  }
  if (desk.items.length > 0) {
    lede.push({ text: " " })
    lede.push({ text: `${plural(desk.items.length, "invoice")} ${desk.items.length === 1 ? "needs" : "need"} you`, strong: true })
    lede.push({
      text:
        needsEarlier > 0 && needsThisWeek > 0
          ? ` (${count(needsEarlier)} from before this week).`
          : needsEarlier > 0
            ? `, from before this week.`
            : ".",
    })
  }
  if (unlinkedLines.length > 0) {
    lede.push({ text: " " })
    lede.push({ text: `${money(unlinkedTotal, { cents: true })} of supplies`, strong: true })
    lede.push({ text: " isn't linked to an ingredient yet, so your food cost is missing it." })
  }

  const pills: InvoiceWeek["pills"] = []
  if (checked.length > 0) {
    pills.push({
      tone: "good",
      label: `${count(checked.length)} checked${unlinkedLines.length === 0 ? " and counted" : ""}`,
      href: "/dashboard/invoices/all",
    })
  }
  if (desk.items.length > 0) {
    pills.push({
      tone: "warn",
      label: `${count(desk.items.length)} need you · ${money(needTotal, { cents: true })}`,
      href: "/dashboard/invoices#iv-needs",
    })
  }
  if (pastDue.length > 0) {
    pills.push({ tone: "warn", label: plural(pastDue.length, "past due notice"), href: "/dashboard/invoices#iv-needs" })
  }
  if (unlinkedLines.length > 0) {
    pills.push({
      tone: "bad",
      label: `${plural(unlinkedLines.length, "line")} not linked · ${money(unlinkedTotal, { cents: true })}`,
      href: "/dashboard/ingredients",
    })
  }

  const statusOf = (i: LoadedInvoice): WeekRow["status"] => {
    const { tone, word } = invoiceStanding({ status: i.status, gap: openGap(i), isReturn: i.isReturn })
    if (tone === "warn" && desk.items.find((x) => x.key === i.id)?.confirmStore) return { tone, label: "Confirm store" }
    const n = i.lines.filter(unlinkedLine).length
    if (tone === "good" && n > 0) return { tone: "warn", label: `Link ${plural(n, "line")}` }
    return { tone, label: word }
  }

  const noteOf = (i: LoadedInvoice) => {
    const n = i.lines.filter(unlinkedLine).length
    const lines =
      n > 0 ? `${count(n)} of ${plural(i.lines.length, "line")} not linked` : plural(i.lines.length, "line")
    return [i.number ? `#${i.number}` : null, lines].filter(Boolean).join(" · ")
  }

  const ordered = [...inWeek].sort(
    (a, b) => utcDay(b.invoiceDate as Date) - utcDay(a.invoiceDate as Date) || b.totalAmount - a.totalAmount,
  )
  const shown = ordered.slice(0, WEEK_ROWS)
  const days: InvoiceWeek["days"] = []
  for (const i of shown) {
    const label = (i.invoiceDate as Date).toLocaleDateString("en-US", {
      weekday: "short",
      month: "short",
      day: "numeric",
      timeZone: "UTC",
    })
    let day = days[days.length - 1]
    if (!day || day.label !== label) {
      day = { label, rows: [] }
      days.push(day)
    }
    day.rows.push({
      key: i.id,
      href: `/dashboard/invoices/${i.id}`,
      vendor: i.vendor,
      note: noteOf(i),
      store: i.storeName ?? "No store",
      total: money(i.totalAmount, { cents: true }),
      status: statusOf(i),
    })
  }

  const byVendor = new Map<string, number>()
  for (const i of d.received.filter((x) => x.status !== "REJECTED")) {
    byVendor.set(i.vendor, (byVendor.get(i.vendor) ?? 0) + i.totalAmount)
  }
  const vendorRows = [...byVendor.entries()].sort((a, b) => b[1] - a[1])
  const maxVendor = vendorRows[0]?.[1] ?? 0

  return {
    window: `${D(new Date(start))} to ${D(new Date(end))}`,
    lede,
    pills,
    days,
    more: Math.max(0, ordered.length - shown.length),
    unlinked:
      unlinkedLines.length === 0
        ? null
        : { lines: unlinkedLines.length, total: money(unlinkedTotal, { cents: true }), top },
    vendors: vendorRows.slice(0, VENDOR_ROWS).map(([name, v]) => ({
      name,
      amount: money(v),
      share: maxVendor > 0 ? Math.max(0, v / maxVendor) : 0,
    })),
    vendorsTotal: money(vendorRows.reduce((t, [, v]) => t + v, 0), { cents: true }),
    needs: desk.items,
    missing: d.missing,
    free: freeOf(d),
    pastDue,
    needsTotal: money(needTotal, { cents: true }),
    stores: desk.stores,
  }
}

/**
 * What the spend was on — grouped on the CANONICAL ingredient.
 *
 * 481 distinct product names cover the same goods four spellings deep; ground
 * beef alone is four rows and $56k spread across them. 98.6% of lines carry a
 * `canonicalIngredientId`, and that column already unifies them, so a table
 * keyed on `productName` would rank a $45k ingredient below a $12k one
 * (measurement §4). Lines with no canonical match — six spellings of a can
 * liner, gloves, a mis-read tax row, $846 in all — are grouped under their own
 * name and counted in the note (§5).
 */
function productsOf(d: InvoiceData): InvoiceProducts {
  interface Agg {
    rawName: string
    vendors: Set<string>
    /** What the bills print, by unit word: case, 8, "CS". */
    billed: Map<string, { n: number; code: string | null }>
    /** The same in recipe units; null once one line can't be converted. */
    converted: number | null
    pack: ReturnType<PackOf> | null
    spend: number
    canonical: boolean
  }

  const build = (list: LoadedInvoice[]) => {
    const by = new Map<string, Agg>()
    for (const i of list) {
      for (const l of i.lines) {
        if (isFeeRow(l)) continue
        const key = l.canonicalId ?? `raw:${l.productName}`
        const a = by.get(key) ?? {
          rawName: l.canonicalName ?? l.productName,
          vendors: new Set<string>(),
          billed: new Map<string, { n: number; code: string | null }>(),
          converted: 0,
          pack: packFor(l, d.packOf),
          spend: 0,
          canonical: l.canonicalId !== null,
        }
        const unit = unitWord(l.unit)
        const reading = readingOf(l, i)
        a.vendors.add(i.vendor)
        a.billed.set(unit, { n: (a.billed.get(unit)?.n ?? 0) + l.quantity, code: l.unit })
        a.converted = a.converted === null || reading === null ? null : a.converted + reading.qty
        a.spend += l.extendedPrice
        by.set(key, a)
      }
    }
    return by
  }

  /**
   * What an item's amounts are added in: the bill's one unit when that is a
   * case or nothing better is known, else recipe units. Null when its bills
   * mix units that can't be added.
   */
  const basisOf = (a: Agg): string | null => {
    const only = a.billed.size === 1 ? [...a.billed.keys()][0] : null
    if (only !== null && isBoxUnit(only)) return only
    if (a.converted !== null && a.pack !== null) return "recipe"
    return only
  }
  const amountIn = (a: Agg, basis: string | null): number | null =>
    basis === null ? null : basis === "recipe" ? a.converted : a.billed.size === 1 ? (a.billed.get(basis)?.n ?? null) : null
  const priceIn = (a: Agg, basis: string | null): number | null => {
    const n = amountIn(a, basis)
    return n !== null && n > 0 ? a.spend / n : null
  }

  const now = build(d.inRange)
  const before = d.prior ? build(d.prior) : null

  const ranked = [...now.entries()].sort((a, b) => b[1].spend - a[1].spend)

  const built = ranked.slice(0, PRODUCT_ROWS).map(([key, a]) => {
    const basis = basisOf(a)
    const up = priceIn(a, basis)
    const was = before?.get(key)
    const wasUp = was ? priceIn(was, basis) : null
    const move = up !== null && wasUp !== null && wasUp !== 0 ? ((up - wasUp) / wasUp) * 100 : null
    const n = amountIn(a, basis)
    const said =
      n === null || basis === null
        ? null
        : basis === "recipe"
          ? {
              qty: boughtWords(n, a.pack!.unit, a.pack!.box),
              price: up === null ? "" : priceWords(up, a.pack!.box && n >= a.pack!.box.per * 0.98 ? a.pack!.box : a.pack!.unit),
            }
          : { qty: billQty(Math.round(n), a.billed.get(basis)?.code ?? null), price: up === null ? "" : billPrice(up, basis) }
    return { key, a, move, said }
  })

  const uncosted = [...now.values()].filter((a) => !a.canonical)
  const uncostedSpend = uncosted.reduce((t, a) => t + a.spend, 0)

  return {
    rows: built.map(({ key, a, move, said }) => ({
      key,
      name: plainName(a.rawName),
      rawName: a.rawName,
      vendor: a.vendors.size === 1 ? [...a.vendors][0] : plural(a.vendors.size, "vendor"),
      qty: said?.qty ?? "",
      spend: money(a.spend),
      price: said?.price ?? "",
      moved:
        move === null
          ? "No earlier price"
          : Math.abs(move) < 2
            ? "Same price"
            : `${move > 0 ? "▲" : "▼"} ${Math.abs(move).toFixed(0)}%`,
      movedTone: move === null || Math.abs(move) < 2 ? null : move > 0 ? "warn" : "good",
    })),
    meta: `biggest first · ${d.rangeLabelText}`,
    note:
      `Each item is added up across every vendor and every name a bill gives it. ` +
      (uncosted.length === 0
        ? `Every line in these dates is linked to an ingredient.`
        : `${plural(uncosted.length, "item")} worth ${money(uncostedSpend)} ` +
          `${pluralWord(uncosted.length, "is", "are")} not linked to an ingredient, so food cost is missing ${pluralWord(uncosted.length, "it", "them")}.`),
  }
}

/**
 * The phone's two lists.
 *
 * The first is NOT `status = REVIEW`. Five of the seven invoices whose figures
 * are actually wrong are `MATCHED` — including the $2,691 double-counted
 * return — so a phone that split on status would file the two largest errors
 * in the account under "Settled" and show a reader twelve pack-shape warnings
 * instead. It is ordered the same way the desk's queue is: by what the mistake
 * is worth, then by the invoice's size.
 */
function phoneQueuesOf(d: InvoiceData): InvoicePhoneQueues {
  const broken = d.all.filter(openGap)
  const flagged = d.all.filter((i) => i.status === "REVIEW" && reconciles(i))

  // The second line carries the due date the desk's Due column carries, and
  // for the same reason: this is the only invoice LIST a phone has. `.rt em`
  // is already spoken for by what the row is in the queue FOR — a gap, or the
  // reason it is held — so the date goes in the detail beside the vendor,
  // where "past due" is a statement about the printed date and not about
  // payment, which nothing here records.
  const due = (i: LoadedInvoice) =>
    i.dueDate === null
      ? ""
      : ` · ${daysUntil(i.dueDate, d.today) < 0 ? "past due" : "due"} ${D(i.dueDate)}`

  const row = (i: LoadedInvoice, note: string, tone: "up" | "down"): MListRow => ({
    key: i.id,
    href: `/dashboard/invoices/${i.id}`,
    title: i.number,
    detail: `${i.vendor}${i.invoiceDate ? ` · ${D(i.invoiceDate)}` : ""}${due(i)}`,
    value: money(i.totalAmount, { cents: true }),
    note,
    noteTone: tone,
  })

  const needs = [
    ...broken
      .slice()
      .sort((a, b) => Math.abs(gapOf(b)) - Math.abs(gapOf(a)))
      .map((i) => {
        const g = gapOf(i)
        return row(i, `${money(Math.abs(g), { cents: true })} ${g < 0 ? "short" : "over"}`, "down")
      }),
    ...flagged
      .slice()
      .sort((a, b) => Math.abs(b.totalAmount) - Math.abs(a.totalAmount))
      .map((i) =>
        row(i, i.reviewReasons[0]?.kind.replace(/_/g, " ") ?? "held, no reason", "down"),
      ),
  ]

  const settled = d.received
    .filter((i) => reconciles(i) && i.status !== "REVIEW")
    .slice(0, 5)
    .map((i) => row(i, "reconciles", "up"))

  return {
    needsLook: needs.slice(0, 5),
    settled,
    needsMeta: count(needs.length),
    settledMeta: `last ${RECEIVED_DAYS} days`,
    sub:
      `${count(flagged.length)} in review · ` +
      `${count(broken.length)} ${broken.length === 1 ? "does" : "do"} not reconcile`,
    firstHref: needs.length > 0 ? `/dashboard/invoices/${needs[0].key}` : "/dashboard/invoices",
  }
}

/* -- assembly --------------------------------------------------------- */

export function getInvoicesSectionPromises(
  input: InvoicesInput,
): StreamedSections<InvoicesSections> {
  const dataP = classify(() => loadInvoices(input), {
    retryAction: "retryInvoices",
    isEmpty: (d) => d.all.length === 0,
    // `d.all` is the fixed trailing `RECEIVED_DAYS`, not the reader's range, so
    // "widen the filters and date range" was advice that could not change this
    // page — and this page has no filters to widen either. See the reason's
    // note in `section-data.ts`.
    emptyReason: "nothing_received",
  })

  const s = <T,>(f: (d: InvoiceData) => T) =>
    guardSection(dataP.then((sd) => mapReady(sd, f)), "retryInvoices")

  return {
    headline: s(headlineOf),
    desk: s(deskOf),
    list: s(listOf),
    spend: s(spendOf),
    documents: s(documentsOf),
    review: s(reviewOf),
    products: s(productsOf),
    phoneQueues: s(phoneQueuesOf),
    week: s(weekOf),
  }
}

