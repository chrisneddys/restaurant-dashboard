import { NextRequest, NextResponse } from "next/server"
import { getServerSession } from "next-auth"
import { authOptions, hasOwnerAccess } from "@/lib/auth"
import { prisma } from "@/lib/prisma"
import { Prisma } from "@/generated/prisma/client"
import { countEmailPdfAttachments, fetchInvoiceEmails, getEmailAttachments, type GraphAttachment } from "@/lib/microsoft-graph"
import { extractInvoiceData } from "@/lib/gemini-invoice"
import { matchInvoiceToStore } from "@/lib/address-matcher"
import { checkVendorAccount, learnAccountStores, parseVendorAccount, type AccountStores } from "@/lib/invoice-vendor-account"
import { emailInvoicesToCheck } from "@/lib/invoice-check-send"
import { PRICED_INVOICE_STATUSES, verifyInvoice } from "@/lib/invoice-verify"
import { loadPackHistory, type PackHistory } from "@/lib/invoice-pack-prior-load"
import { storedPdfPositions } from "@/lib/invoice-moved-email"
import type { InvoiceSyncProgressEvent } from "@/types/invoice"
import { isCronRequest, rateLimit, RATE_LIMIT_TIERS } from "@/lib/rate-limit"
import { sanitizeInvoiceDate, findLineMathMismatches, findPackShapeAnomalies, findTotalReconciliationMismatch, findEmptyExtraction, findUnsettledPaper, isAccountPaper, describeMoneyProblems, moneyProblemScore, type ReviewReason } from "@/lib/invoice-sanity"
import {
  applyPackShapePriors,
  lineMatchesPrior,
  packDoubt,
} from "@/lib/invoice-pack-prior"
import { putInvoicePdf, type InvoicePdfUpload } from "@/lib/blob"
import { sendGraphMail } from "@/lib/graph-mail"
import { buildPriceAlertEmail, type PriceHike } from "@/lib/price-alert-email"
import { normalizeVendorName, vendorMatchKey } from "@/lib/vendor-normalize"
import { isNewSender, loadSenderHistory, type SenderHistory } from "@/lib/invoice-sender"
import { anyVendorIdentityKey, correctedOriginal, invoiceIdentityKey, loadBillsByNumber, loadHeldBySender, loadInvoiceIdentities } from "@/lib/invoice-identity"
import { linkEarlierLines, matchNewLineItems } from "@/lib/ingredient-matching"
import { autoResolveUnmatchedLines } from "@/lib/ingredient-auto-match"
import { runMatcherAgent } from "@/lib/matcher-run"
import { resolveAutoMatchMode } from "@/lib/ingredient-auto-match-core"
import { bustTags } from "@/lib/cache/cached"
import { recentSuccessSkip, withJobRun } from "@/lib/monitoring/job-run"
import { logger } from "@/lib/logger"
import { resolveInvoiceMailbox } from "@/lib/invoice-mailbox"
import {
  MAX_READ_TRIES,
  attachmentsKey,
  emptySyncState,
  incompleteLookbackDays,
  pdfKey,
  readSyncState,
  serializeSyncState,
  type SyncState,
} from "@/lib/invoice-sync-state"
import { refreshBriefsAfterSync } from "@/lib/chat/brief/after-sync"

const PRICE_ALERT_PCT_THRESHOLD = 5
const PRICE_ALERT_MIN_UNIT_PRICE = 0.5

export const maxDuration = 120

// Per-run work budget. A first sync against an empty Invoice table found 40
// new emails; 40 PDF extractions on 3 workers never fit in maxDuration, Vercel
// killed the run before Phase 3 wrote a row, and every 6h run restarted from
// the same backlog (42 RUNNING JobRun rows, 0 SUCCESS, 2026-09-08 → 09-11).
// Extraction stops *starting* PDFs once the deadline passes (in-flight ones
// finish, bounded by the 60s task timeout), which keeps the whole run inside
// maxDuration with room for the writes; whatever is left is reported as
// `deferred` and picked up by the next run.
//
// Sizing: measured 2026-09-11 against the us-west-2 dev database, 12 emails
// took 104–116s end to end with extraction well inside a 45s budget — the
// balance is Phase 3's per-invoice/per-line writes across regions. The
// workflow's curl gives up at 115s, so a run must land nearer 60s. Six
// emails per run, hourly since 2026-10-28 (it was every 6h, and a week's
// backlog took four days to drain — 13 emails were still waiting that day).
const MAX_MESSAGES_PER_RUN = 6
/**
 * PDFs read per run, across those emails. Since 2026-11-20 every PDF in an
 * email is read (one Invoice row each), so one email can bring several; this
 * keeps the run inside the same extraction budget. The rest are deferred.
 */
const MAX_PDFS_PER_RUN = 8
/**
 * Emails already partly stored (a PDF cut by the cap above, or one whose read
 * failed) get their own small budget, after the new mail: a PDF that keeps
 * failing must not hold a slot new bills need (oldest-first would otherwise
 * put it at the front every run).
 */
const MAX_RETRY_MESSAGES_PER_RUN = 2
const MAX_RETRY_PDFS_PER_RUN = 2
/**
 * An email that already has a row is asked (attachment names only, no
 * download) whether it carries a PDF not stored yet, when it arrived in the
 * last week. At most this many per run.
 */
const RECHECK_STORED_DAYS = 7
const MAX_STORED_RECHECKS = 60
/** Ingredient matching retry: recent invoices whose matching never finished. */
const MATCH_RETRY_DAYS = 30
const MATCH_RETRY_TAKE = 20
/**
 * Time the first read (primary model + fallback) may take, inside the 60s task
 * timeout; the last 8s are for the PDF upload. See gemini-invoice.ts for how
 * it splits between the two models.
 */
const FIRST_READ_BUDGET_MS = 52_000
const EXTRACTION_BUDGET_MS = 30_000
/**
 * A second read is attempted only when the first took less than this, so
 * both fit inside withConcurrency's 60s task timeout (reads run 10–25s).
 */
const REREAD_IF_FIRST_READ_UNDER_MS = 30_000
/** Both reads together must finish by this, measured from the first read's start. */
const REREAD_DEADLINE_MS = 50_000

/** Two printed amounts are the same figure (both absent counts as the same). */
function sameMoney(a: number | null | undefined, b: number | null | undefined): boolean {
  if (a == null || b == null) return a == null && b == null
  return Math.round(Math.abs(Number(a) - Number(b)) * 100) === 0
}

/**
 * The lookback the previous run used, from its JobRun.metadata, else 0. A
 * backfill (`?lookbackDays=70`) only takes six emails per run; without this
 * the runs after it fell back to 30 days and the older emails it had found
 * aged out unread — which is how most of September went missing in 2026.
 */
function readLookback(metadata: unknown): number {
  if (!metadata || typeof metadata !== "object") return 0
  const v = (metadata as Record<string, unknown>).lookbackDays
  return typeof v === "number" && Number.isFinite(v) ? v : 0
}

/** `deferred` as the previous run left it on its JobRun.metadata, else 0. */
function readDeferred(metadata: unknown): number {
  if (!metadata || typeof metadata !== "object") return 0
  const v = (metadata as Record<string, unknown>).deferred
  return typeof v === "number" && Number.isFinite(v) ? v : 0
}

type ProgressEmitter = (event: InvoiceSyncProgressEvent) => void

const PHASE_WEIGHTS = { emails: 0.1, extracting: 0.6, matching: 0.1, writing: 0.2 } as const

function computeProgress(emailPct: number, extractPct: number, matchPct: number, writePct: number): number {
  return Math.round(
    emailPct * PHASE_WEIGHTS.emails +
    extractPct * PHASE_WEIGHTS.extracting +
    matchPct * PHASE_WEIGHTS.matching +
    writePct * PHASE_WEIGHTS.writing
  )
}

/**
 * Run `task(signal)` and give up after `ms`: the signal is aborted so the
 * losing call stops (an LLM request left running after a Promise.race kept
 * its socket open and its tokens billed until the function was frozen).
 */
async function raceWithAbort<T>(task: (signal: AbortSignal) => Promise<T>, ms: number, label: string): Promise<T> {
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      task(controller.signal),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          const err = new Error(`${label} timed out after ${ms}ms`)
          controller.abort(err)
          reject(err)
        }, ms)
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Run async tasks with a concurrency limit. When `deadlineAt` (epoch ms) is
 * given, workers stop *starting* tasks once it passes; in-flight tasks still
 * finish. `unstarted` is the count never launched, so the caller can report
 * them as deferred rather than failed. A task past `taskTimeoutMs` has its
 * signal aborted and counts as failed (null).
 */
async function withConcurrency<T>(
  tasks: ((signal: AbortSignal) => Promise<T>)[],
  limit: number,
  taskTimeoutMs: number = 60_000,
  onProgress?: (completed: number, total: number) => void,
  deadlineAt?: number,
): Promise<{ results: T[]; unstarted: number }> {
  const results: T[] = new Array(tasks.length)
  let nextIndex = 0
  let completed = 0

  async function worker() {
    while (nextIndex < tasks.length) {
      if (deadlineAt !== undefined && Date.now() >= deadlineAt) return
      const index = nextIndex++
      try {
        results[index] = await raceWithAbort(tasks[index], taskTimeoutMs, `Task ${index}`)
      } catch (err) {
        logger.error(`Task ${index} failed:`, err)
        results[index] = null as T
      }
      completed++
      onProgress?.(completed, tasks.length)
    }
  }

  const workers = Array.from(
    { length: Math.min(limit, tasks.length) },
    () => worker()
  )
  await Promise.all(workers)
  return { results, unstarted: tasks.length - nextIndex }
}

interface SyncResult {
  message: string
  scanned: number
  created: number
  skipped: number
  errors: number
  /** New emails this run did not get to (batch cap or time budget). */
  deferred: number
  /** Days back this run searched; carried forward while `deferred > 0`. */
  lookbackDays: number
  /** Per-PDF bookkeeping for the next run (see invoice-sync-state.ts). */
  state?: SyncState
}

/**
 * After a sync run, compare each newly-created line item's unit price against the
 * most-recent prior order for the same (vendor, sku or productName). If any line
 * jumped ≥5% AND the latest unit price is ≥$0.50, log them and send a single
 * consolidated email to PRICE_ALERT_EMAIL (falling back to OTTER_EMAIL).
 *
 * Failures here are logged but never propagated — a flaky email path must not
 * break an otherwise-successful invoice sync.
 */
async function detectAndAlertPriceHikes(invoiceIds: string[], userId: string, accountId: string): Promise<void> {
  const recipient = process.env.PRICE_ALERT_EMAIL || process.env.OTTER_EMAIL
  if (!recipient) {
    logger.warn("PRICE_ALERT_EMAIL / OTTER_EMAIL not set — skipping price-hike email")
  }

  const newLines = await prisma.invoiceLineItem.findMany({
    // Returns / credit memos can't be price hikes — exclude them.
    // Only verified invoices: an alert about a price the sync could not prove
    // would be an alert about a misread.
    where: { invoiceId: { in: invoiceIds }, invoice: { isReturn: false, status: { in: [...PRICED_INVOICE_STATUSES] } } },
    select: {
      sku: true,
      productName: true,
      category: true,
      unit: true,
      unitPrice: true,
      invoice: {
        select: {
          vendorName: true,
          invoiceDate: true,
          invoiceNumber: true,
        },
      },
    },
  })

  // Batch-fetch prior line items for every vendor touched in this sync — one query
  // replaces the old per-line findFirst (previously O(N) queries per sync).
  const vendorNames = Array.from(new Set(newLines.map((l) => l.invoice.vendorName)))
  const priorLines = vendorNames.length > 0
    ? await prisma.invoiceLineItem.findMany({
        where: {
          invoice: {
            accountId,
            vendorName: { in: vendorNames },
            invoiceDate: { not: null },
            status: { in: [...PRICED_INVOICE_STATUSES] },
          },
        },
        select: {
          sku: true,
          productName: true,
          unitPrice: true,
          invoice: { select: { vendorName: true, invoiceDate: true } },
        },
      })
    : []

  type PriorCandidate = { unitPrice: number; date: Date }
  const priorsBySku = new Map<string, PriorCandidate[]>()
  const priorsByName = new Map<string, PriorCandidate[]>()
  for (const p of priorLines) {
    const date = p.invoice.invoiceDate
    if (!date) continue
    const candidate: PriorCandidate = { unitPrice: p.unitPrice, date }
    if (p.sku) {
      const key = `${p.invoice.vendorName}|${p.sku}`
      const arr = priorsBySku.get(key)
      if (arr) arr.push(candidate)
      else priorsBySku.set(key, [candidate])
    } else if (p.productName) {
      const key = `${p.invoice.vendorName}|${p.productName.toLowerCase()}`
      const arr = priorsByName.get(key)
      if (arr) arr.push(candidate)
      else priorsByName.set(key, [candidate])
    }
  }

  const hikes: PriceHike[] = []
  for (const li of newLines) {
    if (!li.invoice.invoiceDate) continue
    if (li.unitPrice < PRICE_ALERT_MIN_UNIT_PRICE) continue

    const currentDate = li.invoice.invoiceDate
    const candidates = li.sku
      ? priorsBySku.get(`${li.invoice.vendorName}|${li.sku}`) ?? []
      : li.productName
        ? priorsByName.get(`${li.invoice.vendorName}|${li.productName.toLowerCase()}`) ?? []
        : []

    let prior: PriorCandidate | null = null
    for (const c of candidates) {
      if (c.date >= currentDate) continue
      if (!prior || c.date > prior.date) prior = c
    }
    if (!prior || prior.unitPrice <= 0) continue

    const pctChange = ((li.unitPrice - prior.unitPrice) / prior.unitPrice) * 100
    if (pctChange < PRICE_ALERT_PCT_THRESHOLD) continue

    hikes.push({
      vendorName: li.invoice.vendorName,
      productName: li.productName,
      sku: li.sku,
      category: li.category,
      unit: li.unit,
      prevPrice: prior.unitPrice,
      prevDate: prior.date,
      latestPrice: li.unitPrice,
      latestDate: li.invoice.invoiceDate,
      pctChange,
      invoiceNumber: li.invoice.invoiceNumber,
    })
  }

  if (hikes.length === 0) {
    logger.info(`Price-alert: no hikes ≥${PRICE_ALERT_PCT_THRESHOLD}% detected across ${newLines.length} new lines`)
    return
  }

  // Sort biggest jump first
  hikes.sort((a, b) => b.pctChange - a.pctChange)

  for (const h of hikes) {
    logger.info(
      `Price hike: ${h.vendorName} ${h.productName} (sku ${h.sku ?? "—"}): ` +
      `$${h.prevPrice.toFixed(2)} → $${h.latestPrice.toFixed(2)} (+${h.pctChange.toFixed(1)}%)`
    )
  }

  if (!recipient) return
  const { subject, html } = buildPriceAlertEmail(hikes)
  const result = await sendGraphMail({ toEmail: recipient, subject, html })
  if (result.sent) {
    logger.info(`Price-alert email sent to ${recipient}: ${hikes.length} hike(s)`)
  } else {
    logger.error(`Price-alert email NOT sent: ${result.error}`)
  }
}

const senderOf = (msg: { from: { emailAddress: { address: string } } | null }) => msg.from?.emailAddress?.address?.trim().toLowerCase() || null

/**
 * Store a PDF that failed to read `tries` times as an invoice held for review:
 * no lines, $0, the PDF attached, the email's sender as the vendor. Says
 * `held: false` if even that row cannot be written (the next run tries again).
 */
async function holdUnreadablePdf(
  unit: {
    msg: { id: string; subject: string | null; receivedDateTime: string; from: { emailAddress: { name: string; address: string } } | null }
    pdf: GraphAttachment
    index: number
  },
  tries: number,
  userId: string,
  accountId: string,
): Promise<{ held: boolean; id: string | null }> {
  const { msg, pdf, index } = unit
  let upload: InvoicePdfUpload | null = null
  try {
    upload = await putInvoicePdf(msg.id, Buffer.from(pdf.contentBytes, "base64"))
  } catch (err) {
    logger.error(`[invoice-sync] could not upload unreadable PDF "${pdf.name}":`, err)
  }
  const sender = msg.from?.emailAddress?.name?.trim() || msg.from?.emailAddress?.address?.trim() || "Unknown sender"
  try {
    const row = await prisma.invoice.create({
      select: { id: true },
      data: {
        ownerId: userId,
        accountId,
        emailMessageId: msg.id,
        emailAttachmentIndex: index,
        emailSubject: msg.subject,
        emailReceivedAt: msg.receivedDateTime ? new Date(msg.receivedDateTime) : null,
        senderEmail: senderOf(msg),
        attachmentName: pdf.name,
        vendorName: sender,
        invoiceNumber: "",
        totalAmount: 0,
        status: "REVIEW",
        reviewReasons: [
          {
            kind: "unreadable_pdf",
            message:
              `This PDF could not be read after ${tries} tries, so nothing from it was counted. ` +
              "Open the PDF and enter the bill by hand if it is one.",
          },
        ] as unknown as Prisma.InputJsonValue,
        pdfBlobPathname: upload?.pathname ?? null,
        pdfBlobUrl: upload?.url ?? null,
        pdfSize: upload?.size ?? null,
        pdfUploadedAt: upload?.uploadedAt ?? null,
      },
    })
    logger.warn(`[invoice-sync] held "${pdf.name}" from "${msg.subject}" for review after ${tries} failed reads`)
    return { held: true, id: row.id }
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") return { held: true, id: null }
    logger.error(`[invoice-sync] could not hold unreadable PDF "${pdf.name}":`, err)
    return { held: false, id: null }
  }
}

/**
 * Recent invoices whose ingredient matching never finished: the sync threw or
 * timed out after the rows were written, and nothing ran it again, so those
 * lines sat in "Needs review" though a learned SKU would have matched them.
 * Bounded by age and count; set-aside bills are never matched.
 */
async function loadMatchRetryInvoiceIds(accountId: string, exclude: string[]): Promise<string[]> {
  const since = new Date(Date.now() - MATCH_RETRY_DAYS * 24 * 60 * 60 * 1000)
  const rows = await prisma.invoice.findMany({
    where: {
      accountId,
      ingredientMatchedAt: null,
      status: { not: "REJECTED" },
      createdAt: { gte: since },
      ...(exclude.length > 0 ? { id: { notIn: exclude } } : {}),
      lineItems: { some: { canonicalIngredientId: null } },
    },
    orderBy: { createdAt: "desc" },
    take: MATCH_RETRY_TAKE,
    select: { id: true },
  })
  return rows.map((r) => r.id)
}

/**
 * Phase 5 (rule-based matching) and 5b (AI auto-match) over this run's new
 * invoices plus any recent ones whose matching never finished. An invoice is
 * stamped `ingredientMatchedAt` only when every phase that applies finished,
 * so a failure here is retried by the next run instead of forgotten. Never
 * throws: matching must not turn a successful sync into a failed one.
 * Returns how many earlier invoices were retried.
 */
async function runIngredientMatching(
  emit: ProgressEmitter,
  counts: InvoiceSyncProgressEvent["counts"],
  userId: string,
  accountId: string,
  createdInvoiceIds: string[],
): Promise<number> {
  let retryIds: string[] = []
  try {
    retryIds = await loadMatchRetryInvoiceIds(accountId, createdInvoiceIds)
  } catch (err) {
    logger.error("[invoice-sync] match-retry lookup failed — matching only this run's invoices:", err)
  }
  if (retryIds.length > 0) {
    logger.info(`[invoice-sync] retrying ingredient matching on ${retryIds.length} earlier invoice(s)`)
  }
  const ids = [...createdInvoiceIds, ...retryIds]
  if (ids.length === 0) return 0

  let finished = true
  try {
    const matchResult = await matchNewLineItems(accountId, ids)
    logger.info(
      `[invoice-sync] matched ${matchResult.matchedBySku} by SKU, ` +
      `${matchResult.matchedByAlias} by alias, ${matchResult.matchedByName} by name, ${matchResult.unmatched} unmatched, ` +
      `${matchResult.costsUpdated} canonical costs refreshed`
    )
  } catch (err) {
    finished = false
    logger.error("Ingredient matching failed:", err)
  }

  // ─── Phase 5b: AI auto-match whatever Phase 5 left unmatched ───
  // Off by default. `shadow` records what the ladder WOULD have linked
  // (IngredientMatchDecision rows, status SHADOW) without touching a single
  // line item; `on` links for real. Its own try/catch because auto-matching
  // is an enhancement — a provider outage or a bad embedding must never turn
  // a successful invoice sync into a failed one.
  const autoMatchMode = resolveAutoMatchMode(process.env.INGREDIENT_AUTO_MATCH)
  if (finished && autoMatchMode !== "off") {
    try {
      emit({
        phase: "matching", status: "processing",
        totalProgress: computeProgress(100, 100, 100, 100),
        detail: `AI auto-matching remaining line items (${autoMatchMode})...`, counts,
      })
      const auto = await autoResolveUnmatchedLines(
        { accountId, ownerId: userId },
        ids,
        { mode: autoMatchMode === "shadow" ? "shadow" : "on" }
      )
      logger.info(
        `[invoice-sync] auto-match (${autoMatchMode}): scanned ${auto.scanned}, ` +
        `${auto.autoExact} exact, ${auto.autoVector} vector, ${auto.autoLlm} llm, ` +
        `${auto.leftForReview} left for review (${auto.suggested} pre-filled, ` +
        `${auto.failed} from errors), ` +
        `${auto.llmCalls} LLM calls, ${auto.costsUpdated} canonical costs refreshed`
      )
    } catch (err) {
      finished = false
      logger.error("Ingredient auto-match failed:", err)
    }

    // ─── Phase 5c: the Matcher agent ───
    // Only when matching is live: links the Matcher's sure look-alikes and
    // makes items for products never bought before (matcher-run.ts). Never
    // throws; what it leaves stays on the Matcher page.
    if (autoMatchMode === "on") {
      const run = await runMatcherAgent({ accountId, ownerId: userId })
      logger.info(
        `[invoice-sync] matcher: linked ${run.linkedProducts} products (${run.linkedLines} lines), ` +
        `created ${run.createdItems} items (${run.createdLines} lines), took back ${run.withdrawnProducts}, ${run.leftForYou} left for the owner, ` +
        `${run.statements.length} statement(s) saved as invoices, ${run.failed} failed`
      )
    }
  }

  // A code learned after a bill was read links that bill's lines too (#577).
  try {
    const caughtUp = await linkEarlierLines(accountId)
    if (caughtUp > 0) logger.info(`[invoice-sync] linked ${caughtUp} earlier line(s) whose code has been learned since`)
  } catch (err) {
    logger.error("[invoice-sync] linking earlier lines failed:", err)
  }

  if (finished) {
    try {
      await prisma.invoice.updateMany({
        where: { id: { in: ids }, accountId },
        data: { ingredientMatchedAt: new Date() },
      })
    } catch (err) {
      // Unstamped invoices are simply matched again next run; safe to re-run.
      logger.error("[invoice-sync] could not stamp ingredientMatchedAt:", err)
    }
  }
  return retryIds.length
}

async function runSync(
  emit: ProgressEmitter,
  userId: string,
  accountId: string,
  lookbackDaysOverride?: number,
): Promise<SyncResult> {
  const counts = { scanned: 0, created: 0, skipped: 0, errors: 0, deferred: 0 }

  // ─── Phase 1: Fetch emails ───
  emit({
    phase: "fetching-emails", status: "fetching", totalProgress: 0,
    detail: "Fetching emails with attachments...", counts,
  })

  // Look back 30 days for first sync, 7 days for subsequent. Owners can pass
  // ?lookbackDays=N to widen the window for one-off backfills (e.g. re-pulling
  // a misclassified return after extractor improvements).
  const lastSync = await prisma.jobRun.findFirst({
    where: { jobName: "invoices.email.sync", status: "SUCCESS" },
    orderBy: { startedAt: "desc" },
    select: { startedAt: true, metadata: true },
  })
  // A run that hit its budget leaves `deferred > 0` on its JobRun row. Keep
  // the wide window until a run clears the backlog; otherwise the emails it
  // deferred age out of the 7-day window and are never synced.
  // `failed` is recorded for the record but deliberately NOT backlog: some
  // emails fail on every run (a statement that is not an invoice), and
  // treating them as backlog would hold the window open and re-send them to
  // the model every hour.
  const backlogPending = readDeferred(lastSync?.metadata) > 0
  // Emails left half stored stay in the window, however old, until each of
  // their PDFs has a row (a backfill's older email whose second PDF was cut).
  const prevState = readSyncState(lastSync?.metadata)
  const incompleteDays = incompleteLookbackDays(prevState)
  // While a backlog remains the window never narrows: an explicit shorter
  // override mid-backfill would otherwise drop the emails the backfill found.
  const carried = Math.max(backlogPending ? readLookback(lastSync?.metadata) : 0, incompleteDays)
  const lookbackDays =
    lookbackDaysOverride != null
      ? Math.max(lookbackDaysOverride, carried)
      : lastSync && !backlogPending
        ? Math.max(7, incompleteDays)
        : Math.max(30, carried)
  const sinceDate = new Date()
  sinceDate.setDate(sinceDate.getDate() - lookbackDays)

  const allMessages = await fetchInvoiceEmails(sinceDate)

  // Filter out non-invoice emails (weekly statements, order confirmations, etc.)
  const SKIP_PATTERNS = [
    "weekly statement",
    // Vitco's monthly "Statement for CHRIS N EDDY'S ..." — a statement, not an
    // invoice; extraction rejected it on every run (1 error/run, 2026-09-11)
    // and, with no Invoice row to dedupe on, it was re-sent to the LLM every 6h.
    "statement for",
    "order confirmation",
    "tracking",
    "delivery notification",
  ]
  const messages = allMessages.filter((m) => {
    const subject = (m.subject ?? "").toLowerCase()
    return !SKIP_PATTERNS.some((pattern) => subject.includes(pattern))
  })

  counts.scanned = messages.length

  emit({
    phase: "fetching-emails", status: "done",
    totalProgress: computeProgress(100, 0, 0, 0),
    detail: `Found ${messages.length} invoice emails (${allMessages.length - messages.length} non-invoice skipped)`, counts,
  })

  if (messages.length === 0) {
    const retried = await runIngredientMatching(emit, counts, userId, accountId, [])
    emit({
      phase: "complete", status: "done", totalProgress: 100,
      detail: "No emails with attachments found", counts,
    })
    if (retried > 0) {
      await bustTags(["invoices", `account:${accountId}`])
      refreshBriefsAfterSync({ accountId })
    }
    return { message: `Sync complete`, ...counts, lookbackDays, state: emptySyncState() }
  }

  // ─── Dedup: skip already-processed PDFs ───
  // A row is (email, PDF position). An email with no row at all is new; one
  // with rows is done unless it carries a PDF whose position has no row yet
  // (a second bill in the same email, or a PDF whose read failed last run).
  // Rows from before 2026-11-20 are all position 0, so an email synced then is
  // still skipped — after one cheap check, while it is recent, that it holds
  // no second PDF the old sync never read.
  const messageIds = messages.map((m) => m.id)
  const existingInvoices = await prisma.invoice.findMany({
    where: {
      OR: [
        { emailMessageId: { in: messageIds } },
        // An email moved to another folder comes back under a new id (#485).
        { accountId, emailReceivedAt: { in: messages.map((m) => new Date(m.receivedDateTime)) } },
      ],
    },
    select: { emailMessageId: true, emailAttachmentIndex: true, emailSubject: true, emailReceivedAt: true, reviewReasons: true },
  })
  const storedByMessage = storedPdfPositions(messages, existingInvoices)
  const recheckSince = Date.now() - RECHECK_STORED_DAYS * 24 * 60 * 60 * 1000
  const toRecheck = messages
    .filter((m) => storedByMessage.has(m.id) && Date.parse(m.receivedDateTime) >= recheckSince)
    .sort((a, b) => b.receivedDateTime.localeCompare(a.receivedDateTime))
    .slice(0, MAX_STORED_RECHECKS)
  const pdfCounts = new Map<string, number>()
  if (toRecheck.length > 0) {
    const { results } = await withConcurrency(
      toRecheck.map((m) => async () => countEmailPdfAttachments(m.id)),
      4,
      15_000,
    )
    // A failed check leaves the email counted as done, as before.
    toRecheck.forEach((m, i) => {
      if (typeof results[i] === "number") pdfCounts.set(m.id, results[i])
    })
  }
  const hasUnstoredPdf = (m: { id: string }): boolean => {
    const stored = storedByMessage.get(m.id)
    if (!stored) return !prevState.noPdf.has(m.id)
    // Left half stored by an earlier run: pending until every PDF has a row.
    if (prevState.incomplete.has(m.id)) return true
    const n = pdfCounts.get(m.id) ?? 0
    for (let i = 0; i < n; i++) if (!stored.has(i)) return true
    return false
  }
  const pending = messages
    .filter(hasUnstoredPdf)
    // Oldest first, so a bounded run drains the backlog from the back and the
    // window shrinks toward steady state instead of re-reading the newest few.
    .sort((a, b) => a.receivedDateTime.localeCompare(b.receivedDateTime))
  counts.skipped = messages.length - pending.length
  // New mail first, with the main budget; partly stored emails after it,
  // with their own small one.
  const freshPending = pending.filter((m) => !storedByMessage.has(m.id))
  const retryPending = pending.filter((m) => storedByMessage.has(m.id))
  const freshMessages = freshPending.slice(0, MAX_MESSAGES_PER_RUN)
  const retryMessages = retryPending.slice(0, MAX_RETRY_MESSAGES_PER_RUN)
  const newMessages = [...freshMessages, ...retryMessages]
  counts.deferred = freshPending.length - freshMessages.length

  // Next run's bookkeeping, built as this run learns. Emails not reached this
  // run carry their entries forward; an email no longer in the window drops.
  const inWindow = new Set(messages.map((m) => m.id))
  const nextState: SyncState = emptySyncState()
  for (const id of prevState.noPdf) if (inWindow.has(id)) nextState.noPdf.add(id)
  for (const [k, v] of prevState.readFailures) {
    if (inWindow.has(k.slice(0, k.lastIndexOf("#")))) nextState.readFailures.set(k, v)
  }
  for (const m of retryPending.slice(MAX_RETRY_MESSAGES_PER_RUN)) {
    nextState.incomplete.set(m.id, m.receivedDateTime)
  }

  emit({
    phase: "extracting", status: "processing",
    totalProgress: computeProgress(100, 0, 0, 0),
    detail: `${newMessages.length} new emails to process (${counts.skipped} already synced, ${counts.deferred} deferred to the next run)`, counts,
  })

  if (newMessages.length === 0) {
    const retried = await runIngredientMatching(emit, counts, userId, accountId, [])
    emit({
      phase: "complete", status: "done", totalProgress: 100,
      detail: `All ${counts.skipped} emails already synced`, counts,
    })
    if (retried > 0) {
      await bustTags(["invoices", `account:${accountId}`])
      refreshBriefsAfterSync({ accountId })
    }
    return { message: `Sync complete`, ...counts, lookbackDays, state: nextState }
  }

  // ─── Phase 2: Extract data from PDFs via OpenAI ───
  // Fetch stores for address matching
  const stores = await prisma.store.findMany({
    where: { accountId, isActive: true },
    select: { id: true, address: true, name: true },
  })

  type ExtractionPayload = Awaited<ReturnType<typeof extractInvoiceData>>["extraction"]
  interface ExtractedInvoice {
    messageId: string
    /** Position among the email's PDFs — `Invoice.emailAttachmentIndex`. */
    attachmentIndex: number
    subject: string | null
    receivedAt: string
    senderEmail: string | null
    attachmentName: string
    extraction: ExtractionPayload
    extractionModel: string
    rawJson: string
    isJunk: boolean
    pdfUpload: InvoicePdfUpload | null
  }

  // Phase 2a: download each email's PDFs. Every PDF not stored yet is one
  // unit of work; a statement sent first no longer hides the bill after it.
  const { results: attachmentLists } = await withConcurrency(
    newMessages.map((msg) => async () => {
      try {
        return await getEmailAttachments(msg.id)
      } catch (err) {
        logger.error(`Failed to fetch attachments for email "${msg.subject}":`, err)
        counts.errors++
        return null
      }
    }),
    3,
    30_000,
  )
  type PdfUnit = { msg: (typeof newMessages)[number]; pdf: GraphAttachment; index: number }
  const freshUnits: PdfUnit[] = []
  const retryUnits: PdfUnit[] = []
  /** Every PDF position each fetched email has, to know when it is complete. */
  const pdfTotal = new Map<string, number>()
  newMessages.forEach((msg, i) => {
    const list = attachmentLists[i]
    if (list == null) {
      // The download failed. Try again next run; after MAX_READ_TRIES give
      // up on the email rather than re-trying it for as long as it is in view.
      const key = attachmentsKey(msg.id)
      const tries = (nextState.readFailures.get(key) ?? 0) + 1
      if (tries >= MAX_READ_TRIES) {
        logger.error(`[invoice-sync] giving up on "${msg.subject}": its attachments failed to download ${tries} times`)
        nextState.readFailures.delete(key)
        nextState.noPdf.add(msg.id)
      } else {
        nextState.readFailures.set(key, tries)
        if (storedByMessage.has(msg.id)) nextState.incomplete.set(msg.id, msg.receivedDateTime)
      }
      return
    }
    nextState.readFailures.delete(attachmentsKey(msg.id))
    if (list.length === 0) {
      nextState.noPdf.add(msg.id)
      return
    }
    pdfTotal.set(msg.id, list.length)
    const stored = storedByMessage.get(msg.id)
    const target = stored ? retryUnits : freshUnits
    list.forEach((pdf, index) => {
      if (!stored?.has(index)) target.push({ msg, pdf, index })
    })
  })
  const units = [
    ...freshUnits.slice(0, MAX_PDFS_PER_RUN),
    ...retryUnits.slice(0, MAX_RETRY_PDFS_PER_RUN),
  ]
  counts.deferred += freshUnits.length - Math.min(freshUnits.length, MAX_PDFS_PER_RUN)
  /** PDF keys that got a row this run (stored, set aside, duplicate, or held). */
  const doneKeys = new Set<string>()
  /** PDF keys whose read or save failed this run. */
  const failedUnits = new Map<string, PdfUnit>()

  const extractionTasks = units.map(({ msg, pdf, index }) => async (signal: AbortSignal) => {
    const label = index > 0 ? `"${msg.subject}" (PDF ${index + 1})` : `"${msg.subject}"`
    try {
      const readStartedAt = Date.now()
      let { extraction, model } = await extractInvoiceData(pdf.contentBytes, pdf.name, {
        signal,
        budgetMs: FIRST_READ_BUDGET_MS,
      })

      // Self-heal: when the money does not add up, read the PDF once more —
      // with the other model, told what the first read got wrong — and keep
      // whichever read is better. Only when the first read left room inside
      // the per-task timeout; otherwise the invoice goes to review as before.
      const problems = describeMoneyProblems(extraction)
      // Whether this PDF still owes its self-check: the money is off and no
      // re-read could be had this run (the first read was too slow to leave
      // room for one, or the re-read failed or timed out).
      let selfCheckOwed = problems.length > 0
      if (problems.length > 0 && Date.now() - readStartedAt < REREAD_IF_FIRST_READ_UNDER_MS) {
        try {
          // Bounded so the task always finishes inside withConcurrency's 60s
          // timeout with the first read in hand; a timeout there would drop
          // the invoice without even counting it as an error. The re-read is
          // aborted at its budget, not left running.
          const budget = Math.max(0, REREAD_DEADLINE_MS - (Date.now() - readStartedAt))
          const second = await raceWithAbort(
            (rereadSignal) =>
              extractInvoiceData(pdf.contentBytes, pdf.name, {
                rereadProblems: problems,
                signal: AbortSignal.any([signal, rereadSignal]),
                budgetMs: budget,
              }),
            budget,
            "re-read",
          )
          const before = moneyProblemScore(extraction)
          const after = moneyProblemScore(second.extraction)
          // The re-read must describe the SAME document: a read that "fixes"
          // the sum by changing the printed subtotal or total, or the number
          // the invoice is stored under, has moved the goalposts, not the lines.
          const sameHeader =
            second.extraction.invoiceNumber?.trim().toUpperCase() === extraction.invoiceNumber?.trim().toUpperCase() &&
            sameMoney(second.extraction.totalAmount, extraction.totalAmount) &&
            sameMoney(second.extraction.subtotal, extraction.subtotal)
          const keep = sameHeader && after < before
          logger.warn(
            `[invoice-sync] re-read ${label} (${problems.length} problem(s)): score ${before} → ${after}` +
              (sameHeader ? "" : ", header differs") +
              (keep ? ", keeping the re-read" : ", keeping the first read")
          )
          if (keep) {
            extraction = second.extraction
            model = `${second.model} (re-read)`
          }
          selfCheckOwed = false
        } catch (err) {
          logger.error(`[invoice-sync] re-read failed for ${label}:`, err)
        }
      }

      // A self-check that could not run is owed, not skipped (#382): the PDF
      // is left unstored and the next run reads it again from the start, as a
      // failed read is, up to MAX_READ_TRIES reads in all. Only the last try
      // keeps a first read whose money is off, and that one goes to Review.
      const key = pdfKey(msg.id, index)
      if (selfCheckOwed && (nextState.readFailures.get(key) ?? 0) + 1 < MAX_READ_TRIES) {
        logger.warn(`[invoice-sync] ${label}: self-check owed, reading it again next run`)
        return null
      }

      let pdfUpload: InvoicePdfUpload | null = null
      try {
        const buffer = Buffer.from(pdf.contentBytes, "base64")
        pdfUpload = await putInvoicePdf(msg.id, buffer)
      } catch (uploadErr) {
        logger.error(`Failed to upload PDF to blob for ${label}:`, uploadErr)
        // Continue without PDF — backfill script can retry later.
      }

      return {
        messageId: msg.id,
        attachmentIndex: index,
        subject: msg.subject,
        receivedAt: msg.receivedDateTime,
        attachmentName: pdf.name,
        extraction,
        extractionModel: model,
        senderEmail: senderOf(msg),
        rawJson: JSON.stringify(extraction),
        isJunk: msg.isJunk === true,
        pdfUpload,
      } satisfies ExtractedInvoice
    } catch (err) {
      logger.error(`Failed to extract invoice from email ${label}:`, err)
      counts.errors++
      return null
    }
  })

  const { results: extracted, unstarted } = await withConcurrency(
    extractionTasks,
    3,
    60_000,
    (completed, total) => {
      const pct = (completed / total) * 100
      emit({
        phase: "extracting", status: "processing",
        totalProgress: computeProgress(100, pct, 0, 0),
        detail: `Extracting invoices (${completed}/${total})...`, counts,
      })
    },
    Date.now() + EXTRACTION_BUDGET_MS,
  )
  counts.deferred += unstarted
  // A null is a failed read (an error, or the task timed out); a hole is a
  // task never started, which is not a failure, only deferred.
  units.forEach((u, i) => {
    if (i in extracted && extracted[i] == null) failedUnits.set(pdfKey(u.msg.id, u.index), u)
  })

  // Holes (never-started tasks) are skipped by filter, nulls are failures.
  const validExtractions = extracted.filter((e): e is ExtractedInvoice => e != null)

  // Give every line the number it will be saved under BEFORE any check runs.
  // A stray "3a" or a missing number is saved as index + 1; if the checks saw
  // the raw value, a flag on that line would point at a number no saved line
  // carries, and the flagged line could still set an ingredient price.
  for (const inv of validExtractions) {
    inv.extraction.lineItems.forEach((li, index) => {
      if (!Number.isInteger(li.lineNumber)) li.lineNumber = index + 1
    })
  }

  // ─── Phase 2.5: Historical pack-shape priors ───
  // The same (vendor, sku) ships the same physical case every week, but the
  // LLM re-derives the PACK/SIZE split per invoice and is nondeterministic
  // about it. Vote over the shapes already accepted for this account and
  // override fresh lines that disagree with a stable majority, BEFORE the
  // sanity checks run — a corrected line doesn't need REVIEW.
  const priorSkus = [
    ...new Set(
      validExtractions.flatMap((inv) =>
        inv.extraction.lineItems.map((li) => li.sku).filter((s): s is string => Boolean(s))
      )
    ),
  ]
  let packPriors: PackHistory["priors"] = new Map()
  let packHistory: PackHistory["history"] = new Map()
  let savedCases: PackHistory["saved"] = new Map()
  if (priorSkus.length > 0) {
    try {
      ;({ priors: packPriors, history: packHistory, saved: savedCases } = await loadPackHistory(accountId, priorSkus))
    } catch (err) {
      logger.error("[invoice-sync] pack-shape prior lookup failed — continuing without priors:", err)
    }
  }
  for (const inv of validExtractions) {
    const { extraction: corrected, corrections } = applyPackShapePriors(inv.extraction, packPriors, savedCases)
    for (const c of corrections) {
      logger.warn(
        `[invoice-sync] pack prior override on ${inv.extraction.vendorName} line ${c.lineNumber} ` +
        `"${c.productName}" (sku ${c.sku}): ${c.from.packSize ?? "-"}×${c.from.unitSize ?? "-"} ` +
        `${c.from.unitSizeUom ?? "-"} → ${c.to.packSize}×${c.to.unitSize} ${c.to.unitSizeUom} ` +
        `(${c.support}/${c.eligible} prior lines agree)`
      )
    }
    inv.extraction = corrected
  }

  emit({
    phase: "matching", status: "processing",
    totalProgress: computeProgress(100, 100, 0, 0),
    detail: `Matching ${validExtractions.length} invoices to stores...`, counts,
  })

  // ─── Phase 3: Match addresses to stores ───
  // An address an owner has already approved for a store is that store. IFS
  // prints "1452 A Sherman Way" for 14523, which the matcher rightly scores
  // as uncertain (0.75) — and so every Van Nuys IFS delivery sat in review
  // for the same confirmation. Once one is approved, the rest follow it.
  // Keyed by `addressKey`: the same vendor prints "1452 A SHERMAN WAY" on one
  // invoice and "1452 A Sherman Way" on the next (IFS I91432-00, 2026-10-28),
  // and an exact-string match missed the approval it should have followed.
  const confirmedAddresses = new Map<string, string>()
  const addressKey = (a: string) => a.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()
  const hasBatchAddress = validExtractions.some((inv) => Boolean(inv.extraction.deliveryAddress))
  if (hasBatchAddress) {
    try {
      const approved = await prisma.invoice.findMany({
        where: { accountId, status: "APPROVED", storeId: { not: null }, deliveryAddress: { not: null } },
        select: { deliveryAddress: true, storeId: true },
        distinct: ["deliveryAddress", "storeId"],
      })
      for (const a of approved) {
        if (a.deliveryAddress && a.storeId) confirmedAddresses.set(addressKey(a.deliveryAddress), a.storeId)
      }
    } catch (err) {
      logger.error("[invoice-sync] approved-address lookup failed — continuing without it:", err)
    }
  }

  // The vendor's own customer number (Sysco's "OpCo045-<account>-" file
  // names) is a second witness for the store; see invoice-vendor-account.ts.
  let accountStores: AccountStores | null = null
  if (validExtractions.some((inv) => parseVendorAccount(inv.attachmentName, inv.subject))) {
    try {
      const settled = await prisma.invoice.findMany({
        where: {
          accountId,
          status: { in: ["APPROVED", "MATCHED"] },
          storeId: { not: null },
          attachmentName: { contains: "OpCo", mode: "insensitive" },
        },
        select: { attachmentName: true, storeId: true, status: true },
      })
      accountStores = learnAccountStores(settled)
    } catch (err) {
      logger.error("[invoice-sync] vendor-account lookup failed — matching by address only:", err)
    }
  }
  const storeNameOf = (id: string) => stores.find((s) => s.id === id)?.name ?? "another store"

  // Vendors this account has had a bill from before. A first bill from a
  // stranger with no delivery address on it is not a supply delivery: on
  // 2026-10-20 a "Re: Coaching That Turns Vision…" email carried a $29,969
  // "BlLL-J46515.pdf" and sat in review as if it were one.
  let knownVendors: Set<string> | null = null
  try {
    const rows = await prisma.invoice.findMany({
      // A set-aside bill does not make its sender known, or its next one
      // would get through.
      where: { accountId, status: { not: "REJECTED" } },
      select: { vendorName: true },
      distinct: ["vendorName"],
    })
    // An account with no bills yet has no one to compare a sender against.
    knownVendors = rows.length > 0 ? new Set(rows.map((r) => vendorMatchKey(r.vendorName))) : null
  } catch (err) {
    logger.error("[invoice-sync] known-vendor lookup failed — not screening senders this run:", err)
  }

  let senders: SenderHistory | null = null
  try {
    senders = await loadSenderHistory(accountId, process.env.MICROSOFT_MAIL_USER_ID)
  } catch (err) {
    logger.error("[invoice-sync] sender lookup failed", err)
  }

  const invoicesToCreate = validExtractions.map((inv) => {
    const fuzzy = inv.extraction.deliveryAddress
      ? matchInvoiceToStore(inv.extraction.deliveryAddress, stores)
      : null
    const confirmedStore = inv.extraction.deliveryAddress
      ? confirmedAddresses.get(addressKey(inv.extraction.deliveryAddress))
      : undefined
    const addressMatch =
      fuzzy && confirmedStore === fuzzy.storeId && fuzzy.confidence < 0.85
        ? { ...fuzzy, confidence: 1 }
        : fuzzy
    const accountCheck = accountStores
      ? checkVendorAccount(
          parseVendorAccount(inv.attachmentName, inv.subject),
          addressMatch?.storeId ?? null,
          accountStores,
          storeNameOf,
        )
      : ({ kind: "none" } as const)
    // A store learned from history that is no longer active is not a store
    // to book into.
    const match =
      accountCheck.kind === "use-account" && stores.some((s) => s.id === accountCheck.storeId)
        ? { storeId: accountCheck.storeId, confidence: 1 }
        : addressMatch

    const emailReceivedAt = inv.receivedAt ? new Date(inv.receivedAt) : null
    const contextLabel = `${inv.extraction.vendorName} #${inv.extraction.invoiceNumber}`
    const invoiceDate = sanitizeInvoiceDate(
      inv.extraction.invoiceDate,
      emailReceivedAt,
      contextLabel
    )
    const dateSuspect =
      Boolean(inv.extraction.invoiceDate) && invoiceDate === null
    // No date printed at all (Vitco's order-credit PDFs have none): the email
    // arrived the day it was issued, and an undated row drops out of every
    // date-filtered total. A date that was read and rejected stays empty —
    // that one goes to review as suspect.
    const datedInvoice =
      invoiceDate ?? (!inv.extraction.invoiceDate ? emailReceivedAt : null)

    const mathMismatches = findLineMathMismatches(inv.extraction.lineItems)
    for (const m of mathMismatches) {
      logger.warn(
        `[invoice-sync] math mismatch on ${contextLabel} line ${m.lineNumber} ` +
        `"${m.productName}": qty ${m.quantity} ${m.unit ?? ""} × $${m.unitPrice} = ` +
        `$${m.computed.toFixed(2)} but extendedPrice=$${m.extendedPrice.toFixed(2)} ` +
        `(implied qty ≈ ${m.impliedQuantity?.toFixed(2) ?? "n/a"})`
      )
    }

    const packAnomalies = findPackShapeAnomalies(inv.extraction.lineItems, {
      isConfirmed: (li) => lineMatchesPrior(inv.extraction.vendorName, li, packPriors),
      doubt: (li) => packDoubt(inv.extraction.vendorName, li, packHistory, savedCases),
    })
    for (const a of packAnomalies) {
      logger.warn(
        `[invoice-sync] pack-shape anomaly on ${contextLabel} line ${a.lineNumber} ` +
        `"${a.productName}" (${a.unit ?? "?"} pack=${a.packSize ?? "-"} × size=${a.unitSize ?? "-"} ${a.unitSizeUom ?? "-"}): ${a.reasons.join("; ")}`
      )
    }

    const totalMismatch = findTotalReconciliationMismatch(inv.extraction)
    if (totalMismatch) {
      logger.warn(
        `[invoice-sync] total mismatch on ${contextLabel}: lines sum to ` +
        `$${totalMismatch.lineSum.toFixed(2)} but closest printed total is ` +
        `$${totalMismatch.closestReference.toFixed(2)} (gap $${totalMismatch.gap.toFixed(2)}, ` +
        `tolerance $${totalMismatch.tolerance.toFixed(2)}) — lines were likely dropped or corrupted`
      )
    }

    // A header with no priced goods lines under it. Checked separately from
    // the reconciliation above, which cannot see this shape: with nothing to
    // sum it returned early and the invoice passed. IFS G95788-00 sat MATCHED
    // that way with $1,474.06 of goods and not one line stored.
    const emptyExtraction = findEmptyExtraction(inv.extraction)
    if (emptyExtraction) {
      logger.warn(
        `[invoice-sync] empty extraction on ${contextLabel}: total ` +
        `$${emptyExtraction.totalAmount.toFixed(2)} with ${emptyExtraction.storedLines} stored line(s) ` +
        "and no priced goods — nothing from this delivery reaches the catalogue"
      )
    }

    // A PDF that is no bill at all: no number, no lines, no money. IFS's
    // "ifs-sharedservices-customer-letter.pdf" (2026-10-09) read that way and
    // the row failed to save (invoiceNumber is required), so the email was
    // never marked done and, as the oldest pending, was re-read and re-uploaded
    // first on every run of the September backfill. It is stored set aside
    // instead, so the message dedup skips it from then on.
    const blankPdf =
      !inv.extraction.invoiceNumber?.trim() &&
      inv.extraction.lineItems.length === 0 &&
      !inv.extraction.totalAmount
    // A statement or payment receipt lists invoice numbers and amounts, not
    // goods: Premier Deli's "Statement" and "Payment Receipt ZELLE" PDFs
    // (2026-10-28) read as $3,948 and $8,091 bills whose lines were only
    // invoice numbers. Stored, they would count those bills' spend again.
    const accountPaper = isAccountPaper(inv.subject, inv.attachmentName, inv.extraction.lineItems)
    const notAnInvoice = blankPdf || accountPaper
    const notASupplier =
      !notAnInvoice &&
      knownVendors !== null &&
      !inv.extraction.deliveryAddress?.trim() &&
      !knownVendors.has(vendorMatchKey(inv.extraction.vendorName ?? ""))

    // Verified or held, by what the document proves — `verifyInvoice`. A
    // line whose arithmetic or pack shape cannot be checked no longer holds an
    // invoice whose total ties out: the line is marked and never prices an
    // ingredient, and the invoice's spend is verified by its own total.
    const verdict = verifyInvoice({
      extraction: inv.extraction,
      dateSuspect,
      match,
      isPackConfirmed: (li) => lineMatchesPrior(inv.extraction.vendorName, li, packPriors),
      packDoubt: (li) => packDoubt(inv.extraction.vendorName, li, packHistory, savedCases),
    })
    // The vendor account and the address disagree about the store (#411):
    // held with the one "which store?" question, money otherwise verified.
    if (accountCheck.kind === "hold") {
      logger.warn(`[invoice-sync] vendor account vs address on ${contextLabel}: ${accountCheck.message}`)
      verdict.reviewReasons.push({ kind: "low_match_confidence", message: accountCheck.message })
      if (verdict.status === "MATCHED") verdict.status = "REVIEW"
    }
    if (senders && isNewSender(senders, inv.extraction.vendorName ?? "", inv.senderEmail)) {
      logger.warn("[invoice-sync] holding a bill from a new sender")
      verdict.reviewReasons.unshift({
        kind: "new_sender",
        message: `It came from ${inv.senderEmail ?? "an address we could not read"}, which has not sent this vendor's bills before. Check with the vendor before you approve or pay it.`,
      })
      verdict.status = "REVIEW"
    }
    const status: "MATCHED" | "REVIEW" | "PENDING" | "REJECTED" =
      notAnInvoice || notASupplier || inv.isJunk ? "REJECTED" : verdict.status

    // Persist WHY it needs review — the detail page renders these so the
    // owner isn't left staring at a bare badge.
    const reviewReasons: ReviewReason[] = notAnInvoice
      ? [
          {
            kind: "not_an_invoice",
            message: accountPaper
              ? "A statement or payment receipt, not a bill: its lines are invoice numbers, not goods. Set aside so that spend is not counted twice."
              : "No invoice number, lines or total on this PDF — it is a letter or notice, not a bill. Set aside.",
          },
        ]
      : inv.isJunk
      ? [
          {
            kind: "junk_mail",
            message: "This came from the junk mail folder. Set aside, and nothing from it is counted, until you approve it.",
          },
          ...verdict.reviewReasons,
        ]
      : notASupplier
      ? [
          {
            kind: "not_a_supplier",
            message:
              "First bill from this sender and no delivery address on it — set aside as not a supply delivery. " +
              "Check it is a real supplier before paying anything.",
          },
        ]
      : verdict.reviewReasons

    return {
      reviewReasons,
      ownerId: userId,
      accountId,
      storeId: match?.storeId ?? null,
      emailMessageId: inv.messageId,
      emailAttachmentIndex: inv.attachmentIndex,
      emailSubject: inv.subject,
      emailReceivedAt,
      senderEmail: inv.senderEmail,
      attachmentName: inv.attachmentName,
      vendorName: normalizeVendorName(inv.extraction.vendorName),
      invoiceNumber: inv.extraction.invoiceNumber ?? "",
      invoiceDate: datedInvoice,
      // Dated from the email, not the PDF: two copies of this bill would
      // carry different dates, so dedup must not compare them.
      dateFromEmail: datedInvoice !== invoiceDate,
      // "NET 30" is terms, not a date: saved as one, it failed the whole bill,
      // and "NET 7" parses, as July 2001.
      dueDate: /^\d{4}-\d{2}-\d{2}/.test(inv.extraction.dueDate ?? "") ? sanitizeInvoiceDate(inv.extraction.dueDate, null, "") : null,
      deliveryAddress: inv.extraction.deliveryAddress,
      subtotal: inv.extraction.subtotal,
      taxAmount: inv.extraction.taxAmount,
      totalAmount: inv.extraction.totalAmount ?? 0,
      isReturn: inv.extraction.isReturn ?? false,
      status,
      matchConfidence: match?.confidence ?? null,
      matchedAt: match ? new Date() : null,
      rawExtractionJson: inv.rawJson,
      extractionModel: inv.extractionModel,
      pdfBlobPathname: inv.pdfUpload?.pathname ?? null,
      pdfBlobUrl: inv.pdfUpload?.url ?? null,
      pdfSize: inv.pdfUpload?.size ?? null,
      pdfUploadedAt: inv.pdfUpload?.uploadedAt ?? null,
      // Goods on a paper that charges $0 are held with it, not counted as a
      // second delivery (#431). What was read stays in `rawExtractionJson`.
      lineItems: findUnsettledPaper(inv.extraction)?.chargesNothing ? [] : inv.extraction.lineItems,
    }
  })

  emit({
    phase: "writing", status: "writing",
    totalProgress: computeProgress(100, 100, 100, 0),
    detail: `Saving ${invoicesToCreate.length} invoices...`, counts,
  })

  // ─── Phase 4: Write to database ───
  const createdInvoiceIds: string[] = []
  const heldIds: string[] = []
  // The same bill arriving in a second email (a forward, a reminder, a
  // receipt) has a new message id, so the message dedup above lets it
  // through. Before this check four bills were stored twice, $3,353 of spend
  // counted double. See `invoiceIdentityKey` for what counts as the same.
  // Since 2026-11-20 the copy is stored set aside (REJECTED, no lines, a
  // "duplicate_bill" reason) instead of not at all: with no row for that PDF
  // it was downloaded and re-read on every run while it stayed in view.
  const numbers = invoicesToCreate.map((inv) => inv.invoiceNumber)
  const [seenIdentities, storedBills, heldBySender] = await Promise.all([
    loadInvoiceIdentities(accountId, numbers),
    loadBillsByNumber(accountId, numbers),
    loadHeldBySender(accountId, numbers),
  ])
  for (let i = 0; i < invoicesToCreate.length; i++) {
    const inv = invoicesToCreate[i]
    const identity = invoiceIdentityKey(
      inv.dateFromEmail ? { ...inv, invoiceDate: null } : inv
    )
    const unitKey = pdfKey(inv.emailMessageId, inv.emailAttachmentIndex)
    // Only a date printed on the bill can prove it is the same one.
    const anyVendor = inv.dateFromEmail || inv.status === "REJECTED" ? null : anyVendorIdentityKey(inv)
    const newSender = inv.reviewReasons.some((r) => r.kind === "new_sender")
    // The same bill held from a new sender. One more like it is its copy; the real one takes its place.
    const sameUndated = invoiceIdentityKey({ ...inv, invoiceDate: null })
    const held = sameUndated ? heldBySender.filter((h) => invoiceIdentityKey({ ...h, invoiceDate: null }) === sameUndated) : []
    const duplicate = Boolean(
      (identity && seenIdentities.has(identity)) || (anyVendor && seenIdentities.has(anyVendor)) || (newSender && held.length > 0)
    )
    if (duplicate) {
      logger.warn(
        `[invoice-sync] setting aside ${inv.vendorName} #${inv.invoiceNumber} ` +
        `($${inv.totalAmount}) from "${inv.emailSubject ?? ""}": already stored from another email`
      )
      inv.status = "REJECTED"
      inv.reviewReasons = [
        {
          kind: "duplicate_bill",
          message:
            "A copy of a bill already stored from another email. Set aside so its spend is not counted twice.",
        },
      ]
      // The original carries the lines; a copy's would only be counted again.
      inv.lineItems = []
    }
    // The same bill sent again with another total (#555). Set aside with its
    // lines, so the owner can count it instead of the first one; until then
    // only the first is spend.
    const original =
      duplicate || inv.status === "REJECTED" || inv.dateFromEmail ? null : correctedOriginal(inv, storedBills)
    if (original) {
      logger.warn(`[invoice-sync] setting aside a corrected copy of ${inv.vendorName} #${inv.invoiceNumber}`)
      inv.status = "REJECTED"
      inv.reviewReasons = [
        {
          kind: "corrected_bill",
          message: "A corrected copy of a bill already stored: the total changed. Only the first copy is counted until you pick this one.",
          otherBillId: original.id,
        },
        ...inv.reviewReasons,
      ]
    }
    try {
      const created = await prisma.invoice.create({
        data: {
          ownerId: inv.ownerId,
          accountId: inv.accountId,
          storeId: inv.storeId,
          emailMessageId: inv.emailMessageId,
          emailAttachmentIndex: inv.emailAttachmentIndex,
          emailSubject: inv.emailSubject,
          emailReceivedAt: inv.emailReceivedAt,
          senderEmail: inv.senderEmail,
          attachmentName: inv.attachmentName,
          vendorName: inv.vendorName,
          invoiceNumber: inv.invoiceNumber,
          invoiceDate: inv.invoiceDate,
          dueDate: inv.dueDate,
          deliveryAddress: inv.deliveryAddress,
          subtotal: inv.subtotal,
          taxAmount: inv.taxAmount,
          totalAmount: inv.totalAmount,
          isReturn: inv.isReturn,
          status: inv.status,
          matchConfidence: inv.matchConfidence,
          matchedAt: inv.matchedAt,
          reviewReasons: inv.reviewReasons.length > 0
            ? (inv.reviewReasons as unknown as Prisma.InputJsonValue)
            : undefined,
          rawExtractionJson: inv.rawExtractionJson,
          extractionModel: inv.extractionModel,
          pdfBlobPathname: inv.pdfBlobPathname,
          pdfBlobUrl: inv.pdfBlobUrl,
          pdfSize: inv.pdfSize,
          pdfUploadedAt: inv.pdfUploadedAt,
          lineItems: {
            create: inv.lineItems.map((li, index) => {
              if (li.unit === "CS" && li.packSize == null) {
                logger.warn(
                  `Line ${li.lineNumber} on ${inv.vendorName} #${inv.invoiceNumber} is unit=CS ` +
                  `but packSize is null — extraction may have missed the Pack column`
                )
              }
              return {
                // Int and required columns: a stray "3a" or a missing name on
                // one line must not fail the whole invoice's save.
                lineNumber: Number.isInteger(li.lineNumber) ? li.lineNumber : index + 1,
                sku: li.sku,
                productName: li.productName?.trim() || li.description?.trim() || li.sku || "Unnamed item",
                description: li.description,
                category: li.category,
                quantity: Number.isFinite(li.quantity) ? li.quantity : 0,
                unit: li.unit,
                packSize: li.packSize,
                unitSize: li.unitSize,
                unitSizeUom: li.unitSizeUom,
                unitPrice: Number.isFinite(li.unitPrice) ? li.unitPrice : 0,
                extendedPrice: Number.isFinite(li.extendedPrice) ? li.extendedPrice : 0,
              }
            }),
          },
        },
      })
      doneKeys.add(unitKey)
      if (newSender && inv.status === "REVIEW") heldBySender.push({ ...inv, id: created.id })
      else if (!duplicate && inv.status !== "REJECTED" && held.length > 0) {
        // Both would count as spend. The reason it was held stays with it.
        await prisma.invoice.updateMany({
          where: { accountId, id: { in: held.map((h) => h.id) }, status: "REVIEW" },
          data: {
            status: "REJECTED",
            reviewReasons: [
              { kind: "duplicate_bill", message: "The same bill came from the vendor's usual address, and that one is counted instead." },
              { kind: "new_sender", message: "" },
            ] as unknown as Prisma.InputJsonValue,
          },
        })
      }
      if (duplicate) {
        counts.skipped++
      } else {
        // A bill set aside as not a supply delivery is kept to look at, but its
        // lines must not reach ingredient matching, costs or price alerts.
        if (inv.status !== "REJECTED") createdInvoiceIds.push(created.id)
        // The owner is told about a first bill from a new sender all the same.
        else if (inv.reviewReasons.some((r) => r.kind === "not_a_supplier" || r.kind === "junk_mail")) heldIds.push(created.id)
        // Junk, or a bill from a new sender, is no original for a real bill to be a copy of.
        const unproven = inv.reviewReasons.some((r) => r.kind === "junk_mail" || r.kind === "new_sender")
        if (!unproven) {
          if (identity) seenIdentities.add(identity)
          if (anyVendor) seenIdentities.add(anyVendor)
          const dateless = invoiceIdentityKey({ ...inv, invoiceDate: null })
          if (dateless) seenIdentities.add(dateless)
        }
        if (inv.status !== "REJECTED" && !unproven) storedBills.push({ ...inv, id: created.id })
        counts.created++
      }
    } catch (err) {
      // Unique constraint violation (P2002) = already processed (race condition safety)
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
        doneKeys.add(unitKey)
        counts.skipped++
      } else {
        const unit = units.find((u) => pdfKey(u.msg.id, u.index) === unitKey)
        if (unit) failedUnits.set(unitKey, unit)
        // Prisma prints the whole create before naming the bad field, and the
        // log line is cut off long before that, so lead with the tail.
        const detail = err instanceof Error ? err.message.slice(-800) : String(err)
        logger.error(`Failed to save invoice ${inv.invoiceNumber}: ${detail}`)
        counts.errors++
      }
    }

    const pct = ((i + 1) / invoicesToCreate.length) * 100
    emit({
      phase: "writing", status: "writing",
      totalProgress: computeProgress(100, 100, 100, pct),
      detail: `Saving invoices (${i + 1}/${invoicesToCreate.length})...`, counts,
    })
  }

  // ─── Phase 4b: PDFs that will not read ───
  // Counted across runs; at MAX_READ_TRIES the PDF is held for review as a
  // row of its own (no lines, $0, the PDF attached) so the owner sees it and
  // the sync stops re-reading it.
  for (const [key, unit] of failedUnits) {
    const tries = (nextState.readFailures.get(key) ?? 0) + 1
    if (tries < MAX_READ_TRIES) {
      nextState.readFailures.set(key, tries)
      continue
    }
    const hold = await holdUnreadablePdf(unit, tries, userId, accountId)
    if (hold.held) {
      doneKeys.add(key)
      if (hold.id !== null) heldIds.push(hold.id)
    } else {
      nextState.readFailures.set(key, tries)
    }
  }

  // Which emails still have a PDF with no row, for the next run.
  for (const msg of newMessages) {
    const n = pdfTotal.get(msg.id)
    if (n == null) continue
    const stored = storedByMessage.get(msg.id)
    let open = false
    for (let i = 0; i < n; i++) {
      const key = pdfKey(msg.id, i)
      if (stored?.has(i) || doneKeys.has(key)) nextState.readFailures.delete(key)
      else open = true
    }
    if (open) nextState.incomplete.set(msg.id, msg.receivedDateTime)
  }

  // ─── Phase 5: match line items to canonical ingredients ───
  const retried = await runIngredientMatching(emit, counts, userId, accountId, createdInvoiceIds)

  // ─── Phase 6: detect price hikes vs prior orders and email the owner ───
  if (createdInvoiceIds.length > 0) {
    try {
      await detectAndAlertPriceHikes(createdInvoiceIds, userId, accountId)
    } catch (err) {
      logger.error("Price-alert detection failed:", err)
    }
  }

  const message =
    `Invoice sync complete: ${counts.created} created, ${counts.skipped} skipped, ${counts.errors} errors` +
    (counts.deferred > 0 ? `, ${counts.deferred} deferred to the next run` : "")
  emit({
    phase: "complete", status: "done", totalProgress: 100,
    detail: message, counts,
  })

  // Bust the owner's invoice/dash/pnl caches if anything actually changed.
  // Skipping the call when `created === 0` keeps idle cron runs from
  // burning a Redis round-trip every minute.
  if (counts.created > 0 || retried > 0) {
    await bustTags(["invoices", `account:${accountId}`])
    // The chat answers "latest invoice" from its brief: rebuild it now.
    refreshBriefsAfterSync({ accountId })
  }

  // ─── Phase 7: tell the owner about invoices filed for review ───
  // Last, so a slow email service holds up nothing the run has already done.
  try {
    const mail = await emailInvoicesToCheck(accountId, [...createdInvoiceIds, ...heldIds])
    if (mail.sent > 0) logger.info(`Invoice-check email sent about ${mail.sent} invoice(s)`)
    else if (mail.reason) logger.warn(`Invoice-check email not sent: ${mail.reason}`)
  } catch (err) {
    logger.error("Invoice-check email failed:", err)
  }

  return { message, ...counts, lookbackDays, state: nextState }
}

/**
 * Leave the leftover count on the JobRun row so the next run's lookback stays
 * wide (see `readDeferred`). withJobRun only writes metadata at create, so
 * merge rather than replace. Best-effort: a failed write must not fail a sync
 * that already committed its invoices.
 */
async function recordDeferred(
  jobRunId: string,
  base: Record<string, unknown> | undefined,
  result: Pick<SyncResult, "deferred" | "errors" | "lookbackDays" | "state">,
): Promise<void> {
  try {
    await prisma.jobRun.update({
      where: { id: jobRunId },
      data: {
        metadata: {
          ...(base ?? {}),
          deferred: result.deferred,
          failed: result.errors,
          lookbackDays: result.lookbackDays,
          ...(result.state ? serializeSyncState(result.state) : {}),
        } as Prisma.InputJsonValue,
      },
    })
  } catch (err) {
    logger.error("recordDeferred failed:", err)
  }
}

export async function POST(request: NextRequest) {
  const limited = await rateLimit(request, RATE_LIMIT_TIERS.strict)
  if (limited) return limited

  const fromCron = isCronRequest(request)
  let userId: string
  let accountId: string

  // One mailbox, one account: see resolveInvoiceMailbox.
  const mailbox = await resolveInvoiceMailbox()
  if (!mailbox.ok) {
    logger.error(`[invoice-sync] ${mailbox.error}`)
    return NextResponse.json({ error: mailbox.error }, { status: 500 })
  }

  if (fromCron) {
    userId = mailbox.userId
    accountId = mailbox.accountId
  } else {
    const session = await getServerSession(authOptions)
    if (!session?.user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    }
    if (!hasOwnerAccess(session.user.role)) {
      return NextResponse.json({ error: "Only owners can sync invoices" }, { status: 403 })
    }
    // The mailbox's bills belong to its account; another account's owner
    // pressing Sync would otherwise file them under their own.
    if (session.user.accountId !== mailbox.accountId) {
      return NextResponse.json({ error: "The invoice mailbox is not connected to this account" }, { status: 403 })
    }
    userId = session.user.id
    accountId = session.user.accountId
  }

  // Optional ?lookbackDays=N override for backfills (e.g. re-pulling a
  // misclassified return, or a month the sync missed). Accepted from the cron
  // secret too since 2026-10-28, so the workflow's manual run can take it.
  // This is THE catch-up after an outage (the old backfill script that
  // skipped this route's checks was deleted 2026-11-20): the window stays
  // open across runs while anything is deferred (see runSync), and dedupe
  // skips every PDF already stored.
  let lookbackDaysOverride: number | undefined
  {
    const raw = new URL(request.url).searchParams.get("lookbackDays")
    if (raw) {
      const parsed = Number.parseInt(raw, 10)
      if (Number.isFinite(parsed) && parsed >= 1 && parsed <= 365) {
        lookbackDaysOverride = parsed
      }
    }
  }

  const wantsSSE = request.headers.get("accept")?.includes("text/event-stream")
  const triggeredBy = fromCron ? "cron" : "manual"
  const jobOpts = {
    triggeredBy: triggeredBy as "cron" | "manual",
    metadata: lookbackDaysOverride !== undefined ? { lookbackDays: lookbackDaysOverride } : undefined,
  }

  if (wantsSSE) {
    const encoder = new TextEncoder()
    const stream = new ReadableStream({
      async start(controller) {
        const emit: ProgressEmitter = (event) => {
          try {
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`))
          } catch { /* client disconnected */ }
        }
        try {
          await withJobRun("invoices.email.sync", jobOpts, async ({ jobRunId, addRows }) => {
            const result = await runSync(emit, userId, accountId, lookbackDaysOverride)
            addRows(result.created)
            await recordDeferred(jobRunId, jobOpts.metadata, result)
            return result
          })
        } catch (error) {
          logger.error("Invoice sync error:", error)
          emit({
            phase: "error", status: "error", totalProgress: 0,
            detail: error instanceof Error ? error.message : "Internal server error",
            counts: { scanned: 0, created: 0, skipped: 0, errors: 0 },
            error: error instanceof Error ? error.message : "Internal server error",
          })
        } finally {
          controller.close()
        }
      },
    })

    return new Response(stream, {
      headers: {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        "Connection": "keep-alive",
        "X-Accel-Buffering": "no",
      },
    })
  }

  // JSON path (cron or non-SSE)
  //
  // A scheduled call (the cron secret, no `?lookbackDays`) that finds a cron
  // run succeeded in the last 20 minutes and left nothing deferred returns
  // `{ skipped: "recent-success" }` and writes nothing: sync-ticker.yml
  // dispatches 6 AM / noon / 6 PM on time and the workflow's backup schedule
  // fires the same slot again later. A run that left emails deferred never
  // stands in, so invoices-sync-drain.sh's follow-up passes always run, and a
  // backfill (explicit lookback) or an owner's manual sync is never skipped.
  const skipIf =
    fromCron && lookbackDaysOverride === undefined
      ? recentSuccessSkip("invoices.email.sync", {
          triggeredBy: "cron",
          accept: (run) => readDeferred(run.metadata) === 0,
        })
      : async () => null
  try {
    const result = await withJobRun("invoices.email.sync", { ...jobOpts, skipIf }, async ({ jobRunId, addRows }) => {
      const r = await runSync(() => {}, userId, accountId, lookbackDaysOverride)
      addRows(r.created)
      await recordDeferred(jobRunId, jobOpts.metadata, r)
      return r
    })
    return NextResponse.json(result)
  } catch (error) {
    logger.error("Invoice sync error:", error)
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Internal server error" },
      { status: 500 }
    )
  }
}
