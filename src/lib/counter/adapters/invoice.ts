import { prisma } from "@/lib/prisma"
import { isFeeRow, tieOut } from "@/lib/invoice-charges"
import { normalizeVendorName } from "@/lib/vendor-normalize"
import { count, money, plural, pluralWord } from "@/lib/counter/format"
import {
  classify,
  guardSection,
  type StreamedSections,
} from "@/lib/counter/adapters/types"
import { mapReady, type SectionData } from "@/lib/counter/section-data"
import { reasonWords } from "@/lib/counter/invoice-reasons"
import { BILL_ITEM_SELECT, billLineWords, billQty, billPrice, billReading } from "@/lib/counter/bill-line"
import { usualPriceWords } from "@/lib/counter/shown-unit"
import { AROUND_DAYS, overchargesIn, type Overcharge } from "@/lib/counter/overcharge"
import { loadPriceMoves } from "@/lib/counter/price-move"
import { PRICED_INVOICE_STATUSES } from "@/lib/invoice-verify"
import { counterToday } from "@/lib/counter/today"
import { logger } from "@/lib/logger"
import { loadPacks } from "@/lib/counter/adapters/shown-units"
import { unitWord } from "@/lib/counter/bill-units"
import { plainName } from "@/lib/counter/plain-names"
import { askWords, chargedKeys, heldReasons, isAsked, isFreeLine, noChargeAnswers, type NoChargeAnswer } from "@/lib/counter/no-charge"
import { isPastDueHandled, noticeWords, pastDueKey, type PastDueNotice } from "@/lib/counter/past-due"
import { loadPastDue } from "@/lib/counter/adapters/past-due"
import { invoiceStanding } from "@/lib/counter/page-words"
import { clock, weekdayDay } from "@/lib/counter/when"
import { shortStoreName } from "@/lib/checks/names"
import type { FigureProps, KvRow, MListRow, MoneyLine, Row } from "@/components/counter"

/**
 * One invoice — `P.invoice` (`docs/counter/counter-prototype.html`, the
 * `P.invoice` block).
 *
 * "The stored PDF and what the model read out of it, side by side, because the
 * failure that matters is a line the table never got."
 *
 * That sentence is the page's whole argument and **this schema cannot make the
 * comparison it describes.** See `headOf`.
 *
 * Measured with the invoices work earlier this session
 * (`docs/counter/measurements/2026-08-28-invoices.md`) and re-probed for this
 * page: all 226 invoices carry a PDF, a raw extraction, a model name and their
 * email provenance, so every panel below has full data except the two the
 * prototype invents.
 *
 * `nodate: true` in the prototype, and rightly — an invoice is a record, not a
 * range. Nothing here reads the date control.
 */

/** Extracted lines the table prints before it stops. */
const LINE_ROWS = 40
/** Rows on the phone's decision list. */
const PHONE_ROWS = 6

export interface InvoiceHead {
  title: string
  sub: string
  cells: FigureProps[]
  phoneCells: FigureProps[]
  /** Null when the invoice ties out — the phone's alert block is dropped. */
  alert: { label: string; value: string; body: string } | null
}

/**
 * The custody check: the stored extraction against the stored line items.
 *
 * `Invoice.rawExtractionJson` is `JSON.stringify(extraction)` and
 * `InvoiceLineItem` is written from `extraction.lineItems` in the same call,
 * carrying `lineNumber` across verbatim. All three writers do it that way —
 * `src/app/api/invoices/sync/route.ts`, `scripts/reprocess-invoices.ts` and
 * `scripts/fix-bad-invoices.ts` — and the second of them additionally DROPS
 * any row whose `lineNumber` is null. So the two collections are the same rows
 * before and after persistence, keyed the same way, and a difference between
 * them is a row that was read and not stored (or stored and not read back).
 *
 * **This is not a second reading of the document.** Nothing in this schema
 * records how many rows the printed page had, so this check sees only what
 * happened BETWEEN the extractor and the table. The other half of the
 * question — whether the extractor itself missed a row — has no witness but
 * the printed subtotal (`headOf`) and the vendor's own subject line
 * (`subjectLineCount`).
 */
interface InvoiceCustody {
  /**
   * Rows in the stored raw extraction. Null when none is stored, or when the
   * stored string will not parse into a `lineItems` array — in which case
   * nothing below it means anything and every other field reads 0.
   */
  rawRows: number | null
  /** `InvoiceLineItem` rows on this invoice. */
  storedRows: number
  /** Raw rows whose line number has fewer line items behind it than raw rows. */
  missing: number
  /** Those rows' `extendedPrice`, summed. 0 when there are none. */
  missingValue: number
  /**
   * True when at least one missing row carried no finite `extendedPrice`, so
   * `missingValue` is a floor rather than the amount.
   */
  missingValueIsFloor: boolean
  /** Line items at a line number the raw extraction does not account for. */
  surplus: number
  /** Their `extendedPrice`, summed. */
  surplusValue: number
}

export interface InvoiceDocument {
  /** The route that streams the stored PDF, or null when there is no file. */
  href: string | null
  meta: string
  /**
   * The row-for-row reconciliation behind `note`.
   *
   * Carried on the section rather than kept inside `countsNote` so the figure
   * has one owner: the note is prose ABOUT this object, and a second place
   * counting the same rows is how one screen comes to disagree with another.
   */
  custody: InvoiceCustody
  note: string
}

/** One line of "What we checked": a pass, a problem, or something to look at. */
export interface InvoiceCheck {
  key: string
  tone: "good" | "bad" | "warn"
  title: string
  body: string
  /** Goods at no charge: the line to answer for, and what was answered. Null until someone does. */
  free?: { lineId: string; arrived: boolean | null }
  /** The vendor's past due email: when the newest came (ISO), and whether it is handled. */
  pastDue?: { noticeAt: string; handled: boolean }
}

export interface InvoiceReasons {
  /**
   * The checklist the invoice page draws: whether the lines tie to what the
   * document prints, whether every goods line reaches an ingredient, then each
   * stored reason. The first two are computed here from the same `gap` and
   * line rows the rest of the page uses, so the list cannot disagree with the
   * arithmetic under the lines.
   */
  checks: InvoiceCheck[]
  invoiceId: string
  meta: string
  note: string
}

export interface InvoiceLines {
  rows: Row[]
  /** By row key: the line a person can link to another ingredient. Fees are not in it. */
  linkable: Record<string, { lineId: string; billed: string; item: string | null; itemId: string | null }>
  phoneRows: MListRow[]
  money: MoneyLine[]
  meta: string
  phoneMeta: string
  note: string
  /** What the phone says when no LINE is flagged — see `linesOf`. */
  phoneEmpty: string
  /** True when the goods tie to the printed subtotal. */
  reconciles: boolean
  /**
   * The row the decision writes back to, and where it currently stands.
   *
   * On THIS section rather than on `reasons`, because that is where
   * `P.invoice` puts the control: the `.btnrow` sits inside "What was
   * extracted", under the money lines, and its note reads "Approve unlocks
   * when the gap is zero". The verdict belongs beside the arithmetic it is a
   * verdict on — `reconciles` above is the gate, and both have to arrive in
   * the same section for the page to be able to honour it.
   */
  invoiceId: string
  /** `Invoice.status` — PENDING, MATCHED, REVIEW, APPROVED or REJECTED. */
  status: string
  /** Whether the document is already recorded as a credit rather than a bill. */
  isReturn: boolean
}

export interface InvoicePanels {
  arrival: { rows: KvRow[]; meta: string }
  matching: { rows: KvRow[]; meta: string; note: string }
}

export interface InvoiceSections {
  head: SectionData<InvoiceHead>
  document: SectionData<InvoiceDocument>
  reasons: SectionData<InvoiceReasons>
  lines: SectionData<InvoiceLines>
  panels: SectionData<InvoicePanels>
}

interface InvoiceInput {
  invoiceId: string
  accountId: string
}

/* -- loading ---------------------------------------------------------- */

interface LineRow {
  id: string
  lineNumber: number
  sku: string | null
  productName: string
  quantity: number
  unit: string | null
  unitPrice: number
  extendedPrice: number
  /** Said as a person would, with what the bill prints when that differs. */
  words: ReturnType<typeof billLineWords>
  matchedTo: string | null
  matchedId: string | null
  matchSource: string | null
  isCharge: boolean
}

interface Reason {
  kind: string
  message: string
  lineNumbers?: number[]
}

interface Loaded {
  id: string
  number: string
  vendor: string
  rawVendor: string
  date: Date | null
  dueDate: Date | null
  status: string
  total: number
  subtotal: number | null
  tax: number | null
  isReturn: boolean
  lines: LineRow[]
  goods: number
  /** What `goods` was compared with: the subtotal, or total less tax. */
  reference: number
  referenceLabel: string
  gap: number | null
  reasons: Reason[]
  /** Lines at no charge nobody has answered for. */
  free: Set<string>
  freeAnswers: Map<string, NoChargeAnswer>
  /** What the vendor emailed about this bill being past due. */
  pastDue: (PastDueNotice & { handled: boolean }) | null
  matchConfidence: number | null
  storeName: string | null
  email: { from: string | null; subject: string | null; at: Date | null; attachment: string | null }
  pdfPath: string | null
  /** The stored extraction's rows against the stored line items. */
  custody: InvoiceCustody
  /** Lines the VENDOR states in the email subject, when it states one. */
  subjectLines: number | null
}

/** One row of `rawExtractionJson.lineItems`, read defensively. */
interface RawExtractionRow {
  lineNumber: number | null
  extendedPrice: number | null
}

/**
 * Reads `rawExtractionJson` as ROWS rather than as a count.
 *
 * Everything is optional on the way in: the column is a `String?` written by
 * three different callers over the life of this account, and a shape that does
 * not parse is a reason to say the check cannot run, never a reason to throw
 * on a page.
 */
function rawExtractionRows(json: string | null): RawExtractionRow[] | null {
  if (!json) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(json)
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== "object") return null
  const lineItems = (parsed as { lineItems?: unknown }).lineItems
  if (!Array.isArray(lineItems)) return null
  return lineItems.map((row) => {
    const r = (row ?? {}) as { lineNumber?: unknown; extendedPrice?: unknown }
    return {
      lineNumber: typeof r.lineNumber === "number" && Number.isFinite(r.lineNumber)
        ? r.lineNumber
        : null,
      extendedPrice: typeof r.extendedPrice === "number" && Number.isFinite(r.extendedPrice)
        ? r.extendedPrice
        : null,
    }
  })
}

/**
 * Pairs the extraction's rows to the stored line items by line number.
 *
 * A line number can legitimately repeat (a document that bills the same code
 * twice), so the pairing is a MULTISET comparison rather than a set one:
 * within each line number, the raw rows beyond the stored count are missing
 * and the stored rows beyond the raw count are surplus. A raw row with no
 * usable line number can never have been stored under one — every writer
 * copies `lineNumber` straight across, and the reprocess script discards such
 * a row outright — so it is counted missing.
 *
 * Where several rows share a line number and only some survived, WHICH of them
 * is the missing one is not recoverable; the excess is taken in the order the
 * extraction lists them. The COUNT is exact either way, and the value is exact
 * whenever the rows sharing a line number carry the same price, which is the
 * only case this has been seen in.
 */
function custodyOf(
  json: string | null,
  stored: ReadonlyArray<{ lineNumber: number; extendedPrice: number }>,
): InvoiceCustody {
  const empty: InvoiceCustody = {
    rawRows: null,
    storedRows: stored.length,
    missing: 0,
    missingValue: 0,
    missingValueIsFloor: false,
    surplus: 0,
    surplusValue: 0,
  }

  const raw = rawExtractionRows(json)
  if (raw === null) return empty

  const NO_NUMBER = "no line number"
  const key = (n: number | null) => (n === null ? NO_NUMBER : String(n))

  const rawBy = new Map<string, RawExtractionRow[]>()
  for (const r of raw) {
    const k = key(r.lineNumber)
    const list = rawBy.get(k)
    if (list) list.push(r)
    else rawBy.set(k, [r])
  }

  const storedBy = new Map<string, number[]>()
  for (const l of stored) {
    const k = key(l.lineNumber)
    const list = storedBy.get(k)
    if (list) list.push(l.extendedPrice)
    else storedBy.set(k, [l.extendedPrice])
  }

  let missing = 0
  let missingValue = 0
  let missingValueIsFloor = false
  for (const [k, rows] of rawBy) {
    // A raw row with no line number was never storable under one, so it is
    // compared against nothing rather than against the stored rows that also
    // lack one — the writers never produce those.
    const held = k === NO_NUMBER ? 0 : (storedBy.get(k)?.length ?? 0)
    for (const row of rows.slice(held)) {
      missing += 1
      if (row.extendedPrice === null) missingValueIsFloor = true
      else missingValue += row.extendedPrice
    }
  }

  let surplus = 0
  let surplusValue = 0
  for (const [k, prices] of storedBy) {
    const read = k === NO_NUMBER ? 0 : (rawBy.get(k)?.length ?? 0)
    for (const price of prices.slice(read)) {
      surplus += 1
      surplusValue += price
    }
  }

  return {
    rawRows: raw.length,
    storedRows: stored.length,
    missing,
    missingValue,
    missingValueIsFloor,
    surplus,
    surplusValue,
  }
}

/** Of a bill's free lines, the ones this vendor charges for on other bills. */
async function askedLines<L extends Parameters<typeof isAsked>[1] & { id: string }>(accountId: string, vendorName: string, lines: L[]): Promise<string[]> {
  if (lines.length === 0) return []
  const others = await prisma.invoiceLineItem.findMany({
    where: {
      sku: { in: lines.flatMap((l) => (l.sku ? [l.sku] : [])) },
      extendedPrice: { gt: 0 },
      invoice: { accountId, status: { not: "REJECTED" } },
    },
    select: { sku: true, extendedPrice: true, invoice: { select: { vendorName: true } } },
  })
  const charged = chargedKeys(others.map((o) => ({ vendorName: o.invoice.vendorName, sku: o.sku, extendedPrice: o.extendedPrice })))
  return lines.filter((l) => isAsked(vendorName, l, charged)).map((l) => l.id)
}

async function loadInvoice(input: InvoiceInput): Promise<Loaded | null> {
  const { invoiceId, accountId } = input

  const [inv, packOf] = await Promise.all([prisma.invoice.findFirst({
    where: { id: invoiceId, accountId },
    select: {
      id: true,
      invoiceNumber: true,
      vendorName: true,
      invoiceDate: true,
      dueDate: true,
      status: true,
      totalAmount: true,
      subtotal: true,
      taxAmount: true,
      isReturn: true,
      reviewReasons: true,
      matchConfidence: true,
      emailSubject: true,
      emailReceivedAt: true,
      attachmentName: true,
      pdfBlobPathname: true,
      rawExtractionJson: true,
      store: { select: { name: true } },
      lineItems: {
        select: {
          id: true,
          lineNumber: true,
          sku: true,
          productName: true,
          quantity: true,
          unit: true,
          unitPrice: true,
          extendedPrice: true,
          packSize: true,
          unitSize: true,
          unitSizeUom: true,
          matchSource: true,
          canonicalIngredient: { select: BILL_ITEM_SELECT },
        },
        orderBy: { lineNumber: "asc" },
      },
    },
  }), loadPacks(accountId)])
  if (!inv) return null

  // The same `tieOut` as Needs you, the sync and the vendor pages, so an
  // invoice cannot tie out on one of them and fail to on another.
  const tie = tieOut(inv.lineItems, {
    subtotal: inv.subtotal,
    taxAmount: inv.taxAmount,
    totalAmount: inv.totalAmount,
  })

  // The raw extraction is the MODEL'S OUTPUT, not the document — see `headOf`
  // for what that rules out and `custodyOf` for what it does prove.
  const custody = custodyOf(inv.rawExtractionJson, inv.lineItems)

  const reasons = heldReasons(inv.reviewReasons) as Reason[]
  // A line the sync could not trust keeps the bill's own words: converting a
  // misread size would print a case price nobody was charged.
  const doubted = new Set(reasons.flatMap((r) => r.lineNumbers ?? []))

  const freeAnswers = noChargeAnswers(inv.reviewReasons)
  const billKey = pastDueKey(inv.vendorName, inv.invoiceNumber)
  // A return or a bill set aside is neither stock nor a bill to pay.
  const [asked, notices] =
    inv.status === "REJECTED" || inv.isReturn
      ? [[], new Map<string, PastDueNotice>()]
      : await Promise.all([
          askedLines(accountId, inv.vendorName, inv.lineItems.filter((l) => !freeAnswers.has(l.id) && isFreeLine(l))),
          billKey ? loadPastDue(accountId, inv.invoiceNumber) : new Map<string, PastDueNotice>(),
        ])
  const free = new Set(asked)
  const notice = billKey ? notices.get(billKey) : undefined

  return {
    id: inv.id,
    number: inv.invoiceNumber,
    vendor: normalizeVendorName(inv.vendorName),
    rawVendor: inv.vendorName,
    date: inv.invoiceDate,
    dueDate: inv.dueDate,
    status: inv.status,
    total: inv.totalAmount,
    subtotal: inv.subtotal,
    tax: inv.taxAmount,
    isReturn: inv.isReturn,
    lines: inv.lineItems.map((l) => {
      const item = l.canonicalIngredient
      return {
        id: l.id,
        lineNumber: l.lineNumber,
        sku: l.sku,
        productName: l.productName,
        quantity: l.quantity,
        unit: l.unit,
        unitPrice: l.unitPrice,
        extendedPrice: l.extendedPrice,
        words: billLineWords(
          l,
          doubted.has(l.lineNumber) ? null : billReading(l, inv.vendorName, item),
          item?.recipeUnit ? packOf({ id: item.id, name: item.name, recipeUnit: item.recipeUnit }) : null,
        ),
        matchedTo: item ? plainName(item.name) : null,
        matchedId: item?.id ?? null,
        matchSource: l.matchSource,
        // A fee is never an ingredient, whichever side of the subtotal it sits.
        isCharge: isFeeRow(l),
      }
    }),
    goods: tie.goods,
    reference: tie.reference,
    referenceLabel: tie.referenceKind === "subtotal" ? "subtotal" : "total before tax",
    gap: tie.reconciles ? null : tie.gap,
    reasons,
    free,
    // A return or a bill set aside is not stock, so there is nothing to change there.
    freeAnswers: inv.status === "REJECTED" || inv.isReturn ? new Map() : freeAnswers,
    pastDue: notice ? { ...notice, handled: isPastDueHandled(inv.reviewReasons, notice) } : null,
    matchConfidence: inv.matchConfidence,
    storeName: inv.store?.name ? shortStoreName(inv.store.name) : null,
    email: {
      from: null,
      subject: inv.emailSubject,
      at: inv.emailReceivedAt,
      attachment: inv.attachmentName,
    },
    pdfPath: inv.pdfBlobPathname,
    custody,
    subjectLines: subjectLineCount(inv.emailSubject),
  }
}

/** This bill's lines that cost well above the same item on the bills around it, by line number. */
type HighLines = ReadonlyMap<number, Overcharge>

/**
 * Read after the bill itself, and only by the two sections that say it, so the
 * figures and the PDF never wait for it. A failure costs the note, not the page.
 */
async function loadHighLines(d: Loaded, accountId: string): Promise<HighLines> {
  const ids = [...new Set(d.lines.flatMap((l) => (l.isCharge || l.matchedId === null ? [] : [l.matchedId])))]
  // A bill still waiting for a decision prices nothing yet, so it has no reading to compare.
  if (d.date === null || d.isReturn || ids.length === 0 || !PRICED_INVOICE_STATUSES.some((x) => x === d.status)) return new Map()
  const today = counterToday()
  const around = new Date(d.date.getTime() + (AROUND_DAYS + 1) * 86_400_000)
  try {
    const { moves } = await loadPriceMoves({ accountId, ingredientIds: ids, asOf: around < today ? around : today })
    return new Map(
      [...moves.values()]
        .flatMap((m) => overchargesIn(m.readings))
        .filter((o) => o.reading.bill.id === d.id)
        .map((o) => [o.reading.bill.line, o]),
    )
  } catch (err) {
    logger.error("[invoice] could not compare a bill with the usual prices", err)
    return new Map()
  }
}

/**
 * The line count the VENDOR states in its own email subject.
 *
 * Individual FoodService and Vitco both send
 * `CHRIS N EDDY'S Order: G95788-00 Total: $1,543.56 Lines: 22`. **79 of this
 * account's 226 invoices carry one** — every IFS invoice and every Vitco
 * invoice; Sysco, Premier Meats, Bear State and Premier Deli send none.
 *
 * This is the count the prototype wanted and this file's first draft said did
 * not exist. It does, for a third of the account, and it is not ours — the
 * vendor is telling us how many lines it sent.
 */
function subjectLineCount(subject: string | null): number | null {
  const m = subject?.match(/\bLines:\s*(\d+)/i)
  return m ? Number(m[1]) : null
}

/* -- helpers ---------------------------------------------------------- */

const D = (d: Date | null) =>
  d === null
    ? "—"
    : d.toLocaleDateString("en-US", {
        month: "short",
        day: "numeric",
        year: "numeric",
        timeZone: "UTC",
      })

const DT = (d: Date | null) => (d === null ? "—" : `${weekdayDay(d)}, ${clock(d)}`)

/* -- sections --------------------------------------------------------- */

/**
 * The strip, and the comparison this page cannot make.
 *
 * `P.invoice` reads `Printed total / Extracted (18 of 19 lines) / Gap (1 line
 * not extracted) / Flagged / Posts to`, and its own note says the failure that
 * matters is "a line the table never got".
 *
 * **Nothing in this schema records how many lines the DOCUMENT had.**
 * `rawExtractionJson` is the MODEL'S OUTPUT, not a second reading of the page,
 * so "18 of 19" is a denominator nobody has and this strip does not print one.
 *
 * That output is still worth comparing against — just for a different
 * question. `custodyOf` pairs its rows to the stored line items and finds the
 * ones that were read and never persisted; it answers "did we KEEP what was
 * read", where this strip answers "does what we kept agree with what the
 * document prints". The document pane carries that half. (An earlier draft of
 * this paragraph claimed the raw count "equals the stored count on every
 * invoice checked", which `countsNote` below had already disproved on nine of
 * them — G95788-00 returned 21 rows and stored none.)
 *
 * What survives is better than a guess and is the same check the Invoices page
 * and the sync now run: **the printed subtotal is the document's own claim
 * about its goods**, so `goods − subtotal` is the only evidence a line went
 * missing. A gap of $1,474.06 on an invoice with no lines is not "one line not
 * extracted", it is "the document says $1,474.06 of goods and we hold none of
 * it". So the cells are `Printed`, `Extracted`, `Gap` — with the gap stated
 * against the subtotal rather than against an invented line count — and
 * `Flagged` counts the reasons actually stored on the row.
 */
function headOf(d: Loaded): InvoiceHead {
  const goodsLines = d.lines.filter((l) => !l.isCharge).length
  const chargeLines = d.lines.length - goodsLines

  const extractedCell: FigureProps = {
    label: "Our lines",
    value: money(d.goods, { cents: true }),
    delta:
      d.lines.length === 0
        ? "no lines at all"
        : plural(goodsLines, "line") + (chargeLines > 0 ? `, plus ${plural(chargeLines, "delivery or fee line")}` : ""),
    deltaTone: d.lines.length === 0 ? "is-down" : "is-flat",
  }
  const gapCell: FigureProps = {
    label: "Gap",
    value: d.gap === null ? "—" : money(Math.abs(d.gap), { cents: true }),
    delta:
      d.gap === null
        ? "the lines match the bill"
        : d.gap > 0
          ? "more than the bill says"
          : "less than the bill says",
    deltaTone: d.gap === null ? "is-flat" : "is-down",
  }

  return {
    title: d.number,
    // `dueDate` is stored by the sync from the extractor's own reading of the
    // document and was rendered nowhere in this product. It goes on the
    // record's own facts line, beside the date it was billed. No "overdue"
    // here: this route takes no clock (`InvoiceInput` is an id and an account,
    // because `P.invoice` is `nodate: true`), and the list — which does take
    // the reader's today — is where the date is judged against it.
    sub:
      `${d.vendor} · ${D(d.date)} · ` +
      `${d.dueDate ? `due ${D(d.dueDate)}` : "no due date"} · ` +
      `${count(d.lines.length)} ` +
      `${d.lines.length === 1 ? "line" : "lines"}` +
      (d.storeName ? ` · ${d.storeName}` : ""),
    cells: [
      {
        label: `Bill ${d.referenceLabel}`,
        value: money(d.reference, { cents: true }),
        delta: d.subtotal === null ? "the bill has no subtotal" : `${money(d.total, { cents: true })} with tax`,
        deltaTone: "is-flat",
      },
      extractedCell,
      gapCell,
      {
        label: "To check",
        value: count(d.reasons.length),
        delta: d.reasons.length === 0 ? "nothing looked misread" : "see What we checked",
        deltaTone: d.reasons.length > 0 ? "is-down" : "is-flat",
      },
      {
        label: "Status",
        value: invoiceStanding({ status: d.status, gap: d.gap !== null, isReturn: d.isReturn }).word,
        delta:
          d.status === "APPROVED" || d.status === "MATCHED"
            ? "Counted in food cost"
            : d.status === "REJECTED"
              ? "Not counted"
              : "Its prices wait until it is approved",
        deltaTone: d.status === "REVIEW" ? "is-down" : "is-flat",
      },
    ],
    phoneCells: [extractedCell, gapCell],
    alert:
      d.gap === null
        ? null
        : {
            label: d.lines.length === 0 ? "No lines were read" : "The lines don't add up",
            value: money(Math.abs(d.gap), { cents: true }),
            body:
              d.lines.length === 0
                ? `The bill is for ${money(d.reference, { cents: true })} and we read none of its lines, so ` +
                  `nothing on this delivery reaches an ingredient.`
                : `The ${plural(d.lines.filter((l) => !l.isCharge).length, "line")} ` +
                  `${pluralWord(d.lines.filter((l) => !l.isCharge).length, "comes", "come")} to ` +
                  `${money(d.goods, { cents: true })}. The bill says ${money(d.reference, { cents: true })}.`,
          },
  }
}

/**
 * The document pane.
 *
 * The prototype renders the PDF beside the extraction and labels it "as
 * received · 2 pages". **Page count is not stored** — no column holds one and
 * nothing writes one — so the meta says what we do know: that the file is
 * held, privately, and is the only copy that proves what a line said.
 *
 * This paragraph read "Page count and file size are not stored —
 * `pdfBlobPathname` and `pdfBlobUrl` are all the row carries" and was wrong
 * about the size: `Invoice.pdfSize` and `Invoice.pdfUploadedAt` are on the row
 * too, and the sync and both PDF backfill scripts all write the size. The
 * storage panel printed "not recorded" about a column that records it. See
 * `panelsOf`.
 *
 * The pane links rather than embeds. The object is private and served through
 * `/api/invoices/{id}/pdf`, which checks the session and the account before it
 * streams a byte; an `<iframe>` of that route would work and would also mean
 * every page load fetches a PDF nobody asked to see.
 */
function documentOf(d: Loaded): InvoiceDocument {
  // NO `.kv` OF COUNTS. This section used to carry one — Attachment, Read by,
  // Lines stored, The model returned, The vendor says — and it was a landmark
  // the fixture does not draw here: `P.invoice`'s `docPane()` is the DOCUMENT,
  // and the counts are the paragraph under it. The `.kv` was removed when the
  // PDF was embedded, and the field that fed it was left behind, built on
  // every request and rendered by neither surface. The counts live in `note`,
  // and the reconciliation they describe lives in `custody`, where a caller
  // can read the figures rather than the sentence.
  return {
    href: d.pdfPath ? `/api/invoices/${d.id}/pdf` : null,
    meta: d.pdfPath ? "the PDF we were sent" : "no PDF",
    custody: d.custody,
    note: countsNote(d),
  }
}

/**
 * Three counts of the same thing, what it means when they disagree, and what
 * the disagreement is worth.
 *
 * Ours is the `InvoiceLineItem` rows. The model's is
 * `rawExtractionJson.lineItems` — what the extractor read before anything
 * persisted it. The vendor's is the count IFS and Vitco put in their own email
 * subject, present on 79 of the account's 226 invoices.
 *
 * They agree on 217. The nine that disagree are all IFS, and the direction
 * matters: **stored one MORE than the vendor says** is this page counting the
 * fuel and pallet charge rows the vendor does not, which is arithmetic rather
 * than loss; **stored one FEWER** is a line that went missing, and on
 * H04728-00 it is corroborated by a $124.68 reconciliation gap from an
 * entirely separate check.
 *
 * G95788-00 is the case that matters. **The model returned 21 lines and zero
 * were stored.** The extraction worked; persisting it did not. That is a
 * different defect from the one the `no_lines` reason on that row describes
 * ("extraction produced no line items at all"), and a different fix: the lines
 * are still sitting in `rawExtractionJson` and can be replayed without going
 * near the PDF or the model again.
 *
 * ## The money, which the counts alone do not carry
 *
 * "One line short" is a different problem on a $40 case of lettuce than on a
 * $2,600 meat order, and the count cannot tell them apart. `custodyOf` pairs
 * the extraction's rows to the stored ones by line number, so the rows with
 * nothing behind them are identified individually and their own
 * `extendedPrice` can be summed — that sum is what this note states. It is the
 * value of what was READ AND NOT STORED, which is not the same figure as the
 * strip's Gap: the Gap is the goods lines against the printed subtotal, and it
 * is the only evidence available about a row the extractor never read in the
 * first place.
 */
function countsNote(d: Loaded): string {
  const stored = d.lines.length
  const c = d.custody
  const parts: string[] = []

  if (c.rawRows === null) {
    parts.push(`We didn't keep our first reading of this bill, so a line dropped after it was read would not show here.`)
  } else {
    // Both directions are said on their own: a bill can lose one line and
    // hold another twice.
    if (c.missing > 0) {
      const unpriced = c.missingValueIsFloor && c.missingValue === 0
      const worth = unpriced ? "" : `, worth ${c.missingValueIsFloor ? "at least " : ""}${money(c.missingValue, { cents: true })},`
      parts.push(
        `We read ${plural(c.rawRows, "line")} but ${count(c.missing)} of them${worth} ` +
          `${pluralWord(c.missing, "is", "are")} missing from the list.` +
          (unpriced ? ` We don't know what ${pluralWord(c.missing, "it is", "they are")} worth.` : ""),
      )
    }
    if (c.surplus > 0) {
      parts.push(
        `${plural(c.surplus, "line")} worth ${money(c.surplusValue, { cents: true })} ` +
          `${pluralWord(c.surplus, "was", "were")} not in our first reading, so ` +
          `${pluralWord(c.surplus, "it", "they")} may be counted twice.`,
      )
    }
    if (c.missing === 0 && c.surplus === 0) {
      parts.push(c.rawRows === 1 ? `The one line we read is on the list.` : `All ${plural(c.rawRows, "line")} we read are on the list.`)
    }
  }

  if (d.subjectLines === null) {
    parts.push(`This vendor doesn't say how many lines it sent.`)
  } else if (d.subjectLines > stored) {
    parts.push(
      `The vendor's email says ${plural(d.subjectLines, "line")}, ${count(d.subjectLines - stored)} more than we have, so something is missing.`,
    )
  } else if (d.subjectLines < stored) {
    parts.push(`The vendor's email says ${plural(d.subjectLines, "line")}. We count delivery and fee lines too.`)
  } else {
    parts.push(`The vendor's email says ${plural(d.subjectLines, "line")} too.`)
  }

  return d.pdfPath
    ? parts.join(" ")
    : `There is no PDF for this invoice, so nothing here can be checked against the bill. ${parts.join(" ")}`
}

/**
 * Why this is in review — the reasons the sync actually stored.
 *
 * These are `Invoice.reviewReasons`, written by `composeReviewReasons`. 35 of
 * the account's 226 invoices carry them, and 26 of those were written by the
 * backfill earlier this session because the rules that produce them postdate
 * the sync that wrote the rows.
 *
 * An invoice with no reasons is not necessarily clean — it may simply predate
 * every rule — and the empty state says that rather than "all good".
 */
/** Reasons whose rule is about the money itself, not about a reading of it. */
const MONEY_REASONS = new Set(["no_lines", "total_reconciliation", "wrong_total", "line_math"])

function checksOf(d: Loaded, high: HighLines): InvoiceCheck[] {
  const printed = d.reference
  const printedWord = d.referenceLabel
  const goodsLines = d.lines.filter((l) => !l.isCharge)
  const unmatched = goodsLines.filter((l) => l.matchedTo === null)

  const checks: InvoiceCheck[] = [
    d.gap === null
      ? {
          key: "ties",
          tone: "good",
          title: `The lines add up to the bill's ${printedWord}`,
          body: `${plural(goodsLines.length, "line")} ${pluralWord(goodsLines.length, "comes", "come")} to ${money(d.goods, { cents: true })}, within a dollar of what the bill says.`,
        }
      : {
          key: "ties",
          tone: "bad",
          title:
            goodsLines.length === 0
              ? "Nothing was read from the PDF"
              : `The lines are ${money(Math.abs(d.gap), { cents: true })} ${d.gap < 0 ? "short" : "over"}`,
          body:
            `${plural(goodsLines.length, "line")} ${pluralWord(goodsLines.length, "comes", "come")} to ` +
            `${money(d.goods, { cents: true })}. The bill's ${printedWord} is ${money(printed, { cents: true })}. ` +
            `You can't approve it until the difference is under a dollar.`,
        },
    unmatched.length === 0
      ? {
          key: "matched",
          tone: "good",
          title: "Every line is linked to an ingredient",
          body:
            goodsLines.length === 0
              ? "There are no lines to link."
              : goodsLines.length === 1 ? "Its cost reaches the recipes that use it." : `All ${count(goodsLines.length)} reach the recipes that use them.`,
        }
      : {
          key: "matched",
          tone: "warn",
          title: `${plural(unmatched.length, "line")} ${pluralWord(unmatched.length, "is", "are")} not linked to an ingredient`,
          body: `Food cost is missing ${pluralWord(unmatched.length, "it", "them")} until linked: ${unmatched
            .slice(0, 3)
            .map((l) => plainName(l.productName))
            .join(", ")}${unmatched.length > 3 ? ", and more" : ""}.`,
        },
  ]

  if (d.pastDue) {
    const { handled, at } = d.pastDue
    checks.push({
      key: "past-due",
      tone: handled ? "good" : "warn",
      title: handled ? `You handled ${d.vendor}'s past due notice` : `${d.vendor} says this bill is past due`,
      body: `${noticeWords(d.pastDue)} ${handled ? "If they send another, this comes back." : "Payments aren't tracked here, so check if it was paid."}`,
      pastDue: { noticeAt: at.toISOString(), handled },
    })
  }

  for (const l of d.lines) {
    const answer = d.freeAnswers.get(l.id)
    const name = l.matchedTo ?? plainName(l.productName)
    if (d.free.has(l.id)) {
      checks.push({
        key: `free:${l.id}`,
        tone: "warn",
        title: askWords(l.words.qty, name),
        body: "A vendor does this to make up for a short order, or when it ran out and sent none. Until you say, it counts as delivered.",
        free: { lineId: l.id, arrived: null },
      })
    } else if (answer) {
      checks.push({
        key: `free:${l.id}`,
        tone: "good",
        title: answer.arrived ? `${name} arrived at no charge` : `${name} at no charge did not arrive`,
        body: answer.arrived
          ? "You said it came, so it counts as stock that cost nothing."
          : `The bill lists ${billQty(answer.quantity, l.unit)}. You said none came, so none of it counts as stock.`,
        free: { lineId: l.id, arrived: answer.arrived },
      })
    }
  }

  for (const l of d.lines) {
    const o = high.get(l.lineNumber)
    if (!o) continue
    checks.push({
      key: `high:${l.id}`,
      tone: "warn",
      title: `${l.matchedTo ?? plainName(l.productName)} cost more than on your other bills`,
      body:
        `${usualPriceWords(l.unitPrice, usualOnBill(l, o), unitWord(l.unit))} from ${d.vendor}. ` +
        `That is ${money(o.extra)} more on this bill. ` +
        (o.back ? "Later bills were back to normal, so it is worth asking them why." : "Worth asking them why."),
    })
  }

  d.reasons.forEach((r, i) => {
    // The tie-out row above already says this one, with today's numbers.
    if (r.kind === "total_reconciliation" || r.kind === "no_lines") return
    checks.push({
      key: `${r.kind}:${i}`,
      tone: MONEY_REASONS.has(r.kind) ? "bad" : "warn",
      ...reasonWords({ kind: r.kind, message: r.message ?? "", lines: r.lineNumbers ?? [] }, d.storeName),
    })
  })

  return checks
}

/** The usual price in the unit this bill prints: the same share of its own price. */
const usualOnBill = (l: LineRow, o: Overcharge) => (l.unitPrice * o.usual) / o.reading.cost

function reasonsOf(d: Loaded, high: HighLines): InvoiceReasons {
  return {
    checks: checksOf(d, high),
    invoiceId: d.id,
    meta:
      d.reasons.length > 0
        ? `${count(d.reasons.length)} to check`
        : d.free.size > 0
          ? "a free line to confirm"
          : d.pastDue && !d.pastDue.handled
            ? "a past due notice"
            : high.size > 0
            ? "a price is higher than usual"
            : "nothing to check",
    note:
      d.reasons.length > 0
        ? "These are the things we were not sure of when we read the bill."
        : d.gap !== null
          ? "Nothing else looked wrong, but the lines still don't match the bill."
          : high.size > 0
            ? "We read the bill fine. A higher price can be a mistake or a deal that lapsed."
          : "Nothing looked wrong. An older bill may have come in before some of these checks existed.",
  }
}

/** Small under the price: what the bill prints, and that it is higher than usual. */
function priceNoteOf(l: LineRow, o: Overcharge | undefined): string {
  const printed = l.words.printed?.price ?? ""
  if (!o) return printed
  const higher = `Higher than your other bills: usually ${billPrice(usualOnBill(l, o), l.unit)}`
  return printed ? `${printed}. ${higher}` : higher
}

/** The extracted lines, and the arithmetic under them. */
function linesOf(d: Loaded, high: HighLines): InvoiceLines {
  const shown = d.lines.slice(0, LINE_ROWS)
  const flagged = new Set(d.reasons.flatMap((r) => r.lineNumbers ?? []))
  const unmatched = d.lines.filter((l) => !l.isCharge && l.matchedTo === null)

  const rows: MoneyLine[] = [
    { label: "Our lines come to", value: money(d.goods, { cents: true }) },
    {
      label: `Bill ${d.referenceLabel}`,
      value: money(d.reference, { cents: true }),
    },
    {
      label: "Gap",
      value: d.gap === null ? "none" : money(Math.abs(d.gap), { cents: true }),
      total: true,
    },
  ]

  return {
    rows: shown.map((l) => ({
      key: l.id,
      cells: {
        n: count(l.lineNumber),
        product: flagged.has(l.lineNumber)
          ? { v: l.productName, cls: "hot" }
          : l.isCharge
            ? { v: l.productName, cls: "" }
            : l.productName,
        qty: l.words.qty,
        price: l.words.price,
        // The bill's own figures, drawn small under those two.
        qtyNote: l.words.printed ? `${l.words.printed.qty} on the bill` : "",
        priceNote: priceNoteOf(l, high.get(l.lineNumber)),
        ext: money(l.extendedPrice, { cents: true }),
        matched: l.isCharge
          ? "Delivery or fee"
          : l.matchedTo === null
            ? { v: "Not linked", cls: "hot" }
            : l.matchedTo,
      },
    })),
    linkable: Object.fromEntries(
      shown.filter((l) => !l.isCharge).map((l) => [l.id, { lineId: l.id, billed: l.productName, item: l.matchedTo, itemId: l.matchedId }]),
    ),
    phoneRows: d.lines
      .filter((l) => flagged.has(l.lineNumber) || (!l.isCharge && l.matchedTo === null))
      .slice(0, PHONE_ROWS)
      .map((l) => ({
        key: `${l.lineNumber}`,
        title: l.productName,
        detail: flagged.has(l.lineNumber) ? "looks misread" : "not linked to an ingredient",
        value: money(l.extendedPrice, { cents: true }),
        note: flagged.has(l.lineNumber) ? "check" : "not linked",
        noteTone: "down" as const,
      })),
    money: rows,
    // "No rule flagged a line" is not "nothing is wrong", and under a red
    // banner it reads as a contradiction. An invoice can be flagged for
    // something the whole document does — its lines not summing to the printed
    // subtotal — which points at no line in particular.
    phoneEmpty:
      d.reasons.length > 0
        ? `No single line looks wrong. ${d.reasons[0].kind === "no_lines" ? "No lines were read from the PDF" : "The bill as a whole needs a look"}.`
        : "Every line is linked and none looks wrong.",
    meta: shown.length < d.lines.length ? `${count(shown.length)} of ${count(d.lines.length)} lines` : plural(d.lines.length, "line"),
    phoneMeta: plural(d.lines.length, "line"),
    reconciles: d.gap === null,
    invoiceId: d.id,
    status: d.status,
    isReturn: d.isReturn,
    note:
      (d.gap === null
        ? "The lines add up to the bill, so nothing is missing. "
        : "The lines don't add up to the bill, so a line may be missing, read twice or misread. ") +
      (unmatched.length > 0
        ? `${plural(unmatched.length, "line")} ${pluralWord(unmatched.length, "is", "are")} not linked to an ingredient, so food cost is missing ${pluralWord(unmatched.length, "it", "them")}.`
        : "Every line is linked to an ingredient."),
  }
}

/** How a line found its ingredient (`InvoiceLineItem.matchSource`). */
const LINKED_BY: Record<string, string> = {
  sku: "By the vendor's item number",
  alias: "By the name on the bill",
  manual: "By hand",
}
/** At or above this the store was matched for sure (`invoice-verify.ts`). */
const SURE_OF_STORE = 0.85

/** Where it came from and how it was filed. Everything here is stored; nothing is derived. */
function panelsOf(d: Loaded): InvoicePanels {
  const goodsLines = d.lines.filter((l) => !l.isCharge)
  const matched = goodsLines.filter((l) => l.matchedTo !== null)
  const bySource = new Map<string, number>()
  for (const l of matched) bySource.set(l.matchSource ?? "unknown", (bySource.get(l.matchSource ?? "unknown") ?? 0) + 1)

  return {
    arrival: {
      meta: "It came by email",
      rows: [
        { label: "Email subject", value: d.email.subject ?? "—" },
        { label: "Received", value: DT(d.email.at) },
        { label: "Attachment", value: d.email.attachment ?? "—" },
        // The name on the document, kept beside the name we file it under —
        // this vendor has ten spellings across six suppliers and the fold is
        // invisible unless the raw string is shown somewhere.
        { label: "Billed as", value: d.rawVendor },
      ],
    },
    matching: {
      meta: "to your ingredients",
      rows: [
        { label: "Lines linked", value: `${count(matched.length)} of ${count(goodsLines.length)}` },
        ...[...bySource.entries()].map(([source, n]) => ({
          label: LINKED_BY[source] ?? "Linked another way",
          value: count(n),
        })),
        { label: "Store", value: d.storeName ?? "None picked" },
        ...(d.matchConfidence !== null && d.matchConfidence < SURE_OF_STORE
          ? [{ label: "Store check", value: "The address only partly matched" }]
          : []),
      ],
      note:
        matched.length === goodsLines.length
          ? "Every line is linked to an ingredient."
          : `${plural(goodsLines.length - matched.length, "line")} ${pluralWord(goodsLines.length - matched.length, "is", "are")} not linked, ` +
            `so food cost is missing ${pluralWord(goodsLines.length - matched.length, "it", "them")}.`,
    },
  }
}

/**
 * The invoice's number and vendor, for the masthead and the breadcrumb.
 *
 * Same reason as `getRecipeName` and `getIngredientName`: a detail route needs
 * its record's name before the sections resolve, and awaiting the loader would
 * need the `no-awaited-loader` exemption that names only the two order routes.
 */
export async function getInvoiceName(
  invoiceId: string,
  accountId: string,
): Promise<{ name: string; vendor: string } | null> {
  const row = await prisma.invoice.findFirst({
    where: { id: invoiceId, accountId },
    select: { invoiceNumber: true, vendorName: true },
  })
  return row
    ? { name: row.invoiceNumber, vendor: normalizeVendorName(row.vendorName) }
    : null
}

/* -- assembly --------------------------------------------------------- */

export function getInvoiceSectionPromises(
  input: InvoiceInput,
): StreamedSections<InvoiceSections> {
  const dataP = classify(() => loadInvoice(input), {
    retryAction: "retryInvoice",
    isEmpty: (d) => d === null,
    emptyReason: "no_match",
  })

  const s = <T,>(f: (d: Loaded) => T) =>
    guardSection(
      dataP.then((sd) => mapReady(sd, (d) => f(d as Loaded))),
      "retryInvoice",
    )

  const highP = dataP.then((sd) =>
    sd.status === "ready" && sd.data ? loadHighLines(sd.data, input.accountId) : (new Map() as HighLines),
  )
  const withHigh = <T,>(f: (d: Loaded, high: HighLines) => T) =>
    guardSection(
      Promise.all([dataP, highP]).then(([sd, high]) => mapReady(sd, (d) => f(d as Loaded, high))),
      "retryInvoice",
    )

  return {
    head: s(headOf),
    document: s(documentOf),
    reasons: withHigh(reasonsOf),
    lines: withHigh(linesOf),
    panels: s(panelsOf),
  }
}

