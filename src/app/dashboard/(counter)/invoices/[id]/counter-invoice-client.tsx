"use client"

import { useScopedHref } from "@/components/counter/shell/use-scoped-href"
import dynamic from "next/dynamic"
import Link from "next/link"
import { useState } from "react"
import {
  Kv,
  MoneyLines,
  Note,
  PageHead,
  Section,
  Table,
  useCounterTransition,
  usePageChrome,
  type Column,
  type Row,
  type SwitchableStore,
} from "@/components/counter"
import type { SectionSources } from "@/lib/counter/adapters/types"
import type { InvoiceCheck, InvoiceHead, InvoiceLines, InvoiceSections } from "@/lib/counter/adapters/invoice"
import { answerNoCharge, handlePastDue, markInvoiceReturn, resolveInvoiceReview } from "@/lib/counter/actions/invoice"
import { Answer, BigNumber, BigNumbers, PageTabs, Button, ButtonLink, ButtonRow, Status, useAct } from "@/components/counter/ui"
import { InvoiceGlyph, type InvoiceGlyphKind } from "../invoices-ui"
import { itemHref, vendorHref } from "@/lib/counter/links"
import { invoiceStanding } from "@/lib/counter/page-words"

/**
 * One invoice, laid out the way Store checks lays out a check: the verdict
 * and its one next step on top, then the document beside "What we checked",
 * then the lines with the arithmetic under them, then where it came from.
 *
 * The adapter's docblock argues the central departure from the prototype:
 * **nothing in this schema records how many lines the document had.** The
 * printed subtotal is the only evidence a line went missing, so the gap is
 * stated against that — and "What we checked" is computed from the same gap
 * the money lines print, so the two cannot disagree.
 *
 * No `DateControl`: an invoice is a record, and a date range cannot narrow one.
 */
type CounterInvoiceSections = SectionSources<InvoiceSections>

const LINE_COLUMNS: Column[] = [
  { key: "n", label: "#", numeric: true },
  { key: "product", label: "On the bill" },
  { key: "qty", label: "Amount", numeric: true },
  { key: "price", label: "Price", numeric: true },
  { key: "ext", label: "Total", numeric: true },
  { key: "matched", label: "Ingredient" },
]

const ASK_SUGGESTIONS = [
  "Why does this invoice need a look?",
  "Which lines are not linked to an ingredient?",
  "Does this invoice add up?",
]

const CHECK_GLYPH: Record<InvoiceCheck["tone"], InvoiceGlyphKind> = {
  good: "ok",
  bad: "miss",
  warn: "open",
}

/**
 * THE DECISION THE PROTOTYPE ASKED FOR, IN THE PLACE IT ASKED FOR IT.
 *
 * `P.invoice` draws one `.btnrow` inside "What was extracted", under the money
 * lines: "Approve and post", "Add the missing line", "Send back to vendor",
 * with the primary DISABLED and a note reading "Approve unlocks when the gap
 * is zero". The invoices list that leads here is noted "a list that ends in a
 * decision, and a review that will not let you approve a gap". None of it was
 * built — the page rendered `reviewReasons` beautifully and offered the reader
 * no way to answer them, so an owner who agreed with a flag and one who
 * disagreed both closed the tab, and the REVIEW queue only grew.
 *
 * `e2e/fidelity/manifest.ts` had declared those four landmarks absent and left
 * the route: "`PATCH /api/invoices/[id]` already accepts `status: "APPROVED"`
 * and stamps `matchedAt`, so approving is one call away… Whoever wants it has
 * the shortest path written down here." Those allowances are deleted in the
 * same commit as this component.
 *
 * ## THE GATE IS THE POINT, NOT THE BUTTONS
 *
 * Approving posts an invoice to COGS. An invoice whose extracted lines do not
 * sum to its own printed total is one where a line went missing, and posting
 * it puts a number into COGS that the document itself contradicts. So the
 * primary is disabled exactly while `reconciles` is false, which is the
 * adapter's `gap === null`, and the note says why rather than leaving a dead
 * control to look broken. That is the whole meaning of "a review that will not
 * let you approve a gap", and it is the reason this control belongs under the
 * arithmetic instead of up beside the review reasons where a first draft put
 * it: the gate and the figure it reads have to be in the same section.
 *
 * Rejecting and marking a credit stay available on a gapped invoice. Both are
 * ways of saying the document is wrong, and refusing them would leave an
 * owner looking at a bad invoice with nothing they are allowed to do.
 *
 * ## THREE SLOTS, FILLED WITH VERBS WE ACTUALLY HAVE
 *
 * The shape is the fixture's — one `.btnrow`, a `.btn--primary`, a `.btn`, a
 * `.btn--quiet`. Two of its three labels are not reproduced, because two of
 * its verbs do not exist here and inventing them is what this codebase
 * refuses to do: nothing creates an `InvoiceLineItem` by hand, so the middle
 * slot takes the credit/return toggle (very often the true answer when the
 * totals look wrong), and the mail integration reads an inbox rather than
 * replying to one, so the quiet slot records Reject where we can keep it.
 *
 * ## THE SHAPE DOES NOT CHANGE WITH THE STATUS
 *
 * A first draft showed Approve/Reject only on a REVIEW invoice and Reopen only
 * on a decided one. `npm run fidelity` refused it, for a better reason than
 * the one it prints: an allowance names an EXACT count, so a control set that
 * changes shape with the row's status is one the gate can never hold again.
 * Fixed slots with labels carrying the state is also the better design —
 * every status offers a way forward and a way back, and an owner who changes
 * their mind reaches for the control they used the first time.
 */
/** Did the free goods come? Once answered, the one button left is the other answer. */
function FreeAnswer({ invoiceId, lineId, arrived }: { invoiceId: string; lineId: string; arrived: boolean | null }) {
  const { act, stateOf, doneOf, busy, error } = useAct()
  const say = (key: string, yes: boolean) => act(key, () => answerNoCharge(invoiceId, lineId, yes), { done: "Saved" })
  return (
    <>
      <ButtonRow>
        {arrived !== true ? (
          <Button state={stateOf("yes")} doneLabel={doneOf("yes")} disabled={busy} onClick={() => say("yes", true)}>
            {arrived === null ? "Yes, free" : "It did arrive"}
          </Button>
        ) : null}
        {arrived !== false ? (
          <Button state={stateOf("no")} doneLabel={doneOf("no")} disabled={busy} onClick={() => say("no", false)}>
            {arrived === null ? "No, not delivered" : "It did not arrive"}
          </Button>
        ) : null}
      </ButtonRow>
      {error ? <Note tight>{error === "forbidden" ? "This account can't change an invoice." : "That didn't save. Try again."}</Note> : null}
    </>
  )
}

/** The vendor says this bill is past due. Handled, or taken back. */
function PastDueAnswer({ invoiceId, noticeAt, handled }: { invoiceId: string; noticeAt: string; handled: boolean }) {
  const { act, stateOf, doneOf, busy, error } = useAct()
  return (
    <>
      <ButtonRow>
        <Button
          state={stateOf("handled")}
          doneLabel={doneOf("handled")}
          disabled={busy}
          onClick={() => act("handled", () => handlePastDue(invoiceId, handled ? null : noticeAt), { done: "Saved" })}
        >
          {handled ? "Not handled yet" : "It's handled"}
        </Button>
      </ButtonRow>
      {error ? <Note tight>{error === "forbidden" ? "This account can't change an invoice." : "That didn't save. Try again."}</Note> : null}
    </>
  )
}

/** What a decided button says for a moment after it saved. */
const DONE_WORDS: Record<"APPROVED" | "REJECTED" | "REVIEW", string> = {
  APPROVED: "Checked",
  REJECTED: "Set aside",
  REVIEW: "Needs a look again",
}

function ReviewDecision({
  invoiceId,
  status,
  isReturn,
  reconciles,
}: {
  invoiceId: string
  status: string
  isReturn: boolean
  reconciles: boolean
}) {
  const { act, stateOf, doneOf, busy: saving, error } = useAct()

  // The status is read by the section that just wrote it, and by the review
  // counts on Invoices. No router.refresh(): both actions revalidate the
  // invoices section (desk and phone), and the action's response carries the
  // re-rendered page, so nothing patches local state and nothing disagrees.
  const run = (key: string, done: string, work: () => Promise<{ ok: true } | { ok: false; error: string }>) =>
    act(key, work, { done })

  const decide = (key: string, to: "APPROVED" | "REJECTED" | "REVIEW") =>
    run(key, DONE_WORDS[to], () => resolveInvoiceReview(invoiceId, to))

  /** The affirmative move available from where this invoice stands. */
  const primary =
    status === "APPROVED"
      ? { label: "Open it again", to: "REVIEW" as const, gated: false }
      : { label: "Approve", to: "APPROVED" as const, gated: true }

  /** Its opposite — never the same target as the primary. */
  const quiet =
    status === "REJECTED"
      ? { label: "Open it again", to: "REVIEW" as const }
      : status === "REVIEW" || status === "APPROVED"
        ? { label: "Set aside", to: "REJECTED" as const }
        : // PENDING / MATCHED: nothing has asked for a verdict, but an owner
          // who distrusts the document can still put it in the queue.
          { label: "Mark as needs a look", to: "REVIEW" as const }

  const blocked = primary.gated && !reconciles

  return (
    <>
      <ButtonRow>
        <Button
          variant="primary"
          state={stateOf("primary")}
          doneLabel={doneOf("primary")}
          disabled={saving || blocked}
          onClick={() => decide("primary", primary.to)}
        >
          {primary.label}
        </Button>
        <Button
          state={stateOf("credit")}
          doneLabel={doneOf("credit")}
          disabled={saving}
          onClick={() =>
            run("credit", isReturn ? "Recorded as a bill" : "Recorded as a credit", () =>
              markInvoiceReturn(invoiceId, !isReturn),
            )
          }
        >
          {isReturn ? "This is a bill, not a credit" : "Record as a credit"}
        </Button>
        <Button
          variant="quiet"
          state={stateOf("quiet")}
          doneLabel={doneOf("quiet")}
          disabled={saving}
          onClick={() => decide("quiet", quiet.to)}
        >
          {quiet.label}
        </Button>
      </ButtonRow>

      {error ? (
        <Note tight>
          {error === "forbidden"
            ? "This account can't change an invoice."
            : error === "no-store"
              ? `This bill has no store yet. ${quiet.to === "REVIEW" ? `Tap "${quiet.label}", then pick` : "Pick"} one under Needs you on Invoices, with all stores showing.`
              : error === "already-counted"
                ? "This bill is already counted from another email, so this copy can't be counted too."
                : "That didn't save. Try again."}
        </Note>
      ) : blocked ? (
        <Note tight>
          You can approve this once the difference is under a dollar. Until then its lines
          don&apos;t match the bill. If the bill itself is wrong, set it aside or record it as a
          credit.
        </Note>
      ) : null}
    </>
  )
}

export function CounterInvoiceClient({
  stores,
  title,
  vendor,
  sections,
}: {
  stores: SwitchableStore[]
  title: string
  vendor: string
  sections: CounterInvoiceSections
}) {
  void stores
  usePageChrome({ leaf: title, askSuggestions: ASK_SUGGESTIONS })

  const { pending } = useCounterTransition()
  const href = useScopedHref()

  return (
    <>

      <PageHead title={`${vendor} · ${title}`} sub="One invoice, checked against its PDF">
        <ButtonLink href={href(vendorHref(vendor))}>Everything from {vendor}</ButtonLink>
      </PageHead>

      <PageTabs
        label="Invoice views"
        tabs={[
          {
            key: "summary",
            label: "Summary",
            content: (
              <>
                <Section bare title="The figures" data={sections.head} pending={pending}>
                  {(h) => <Figures head={h} />}
                </Section>

                <Section bare title="Decision" data={sections.lines} pending={pending}>
                  {(l) => <DecisionBar lines={l} />}
                </Section>

                <div className="stk-cols">
                  <Section title="The invoice" meta={(d) => d.meta} data={sections.document} pending={pending}>
                    {(d) => (
                      <>
                        {d.href ? (
                          <object className="docpane" data={d.href} type="application/pdf" aria-label="The stored invoice PDF">
                            <a href={d.href} target="_blank" rel="noreferrer">
                              Open the PDF
                            </a>
                          </object>
                        ) : null}
                        {d.href ? (
                          <p className="iv-open">
                            <a href={d.href} target="_blank" rel="noreferrer">
                              Open the full PDF
                            </a>
                          </p>
                        ) : null}
                        <Note bare={!d.href}>{d.note}</Note>
                      </>
                    )}
                  </Section>

                  <Section
                    title="What we checked"
                    meta={(r) => r.meta}
                    data={sections.reasons}
                    pending={pending}
                    askAbout="why does this invoice need a look"
                  >
                    {(r) => (
                      <>
                        <ul className="iv-checks">
                          {r.checks.map((c) => (
                            <li key={c.key} className={`iv-check iv-check--${c.tone}`}>
                              <InvoiceGlyph kind={CHECK_GLYPH[c.tone]} />
                              <span>
                                <b>{c.title}</b>
                                <span className="ck-meta">{c.body}</span>
                                {c.free ? <FreeAnswer invoiceId={r.invoiceId} {...c.free} /> : null}
                                {c.pastDue ? <PastDueAnswer invoiceId={r.invoiceId} {...c.pastDue} /> : null}
                              </span>
                            </li>
                          ))}
                        </ul>
                        <Note>{r.note}</Note>
                      </>
                    )}
                  </Section>
                </div>
              </>
            ),
          },
          {
            key: "lines",
            label: "Lines",
            content: (
              <>
                <Section
                  title="Lines"
                  meta={(l) => l.meta}
                  data={sections.lines}
                  pending={pending}
                  askAbout="which lines are not linked to an ingredient"
                >
                  {(l) => (
                    <>
                      <LinesTable lines={l} vendor={vendor} />
                      <div className="stk-under">
                        <MoneyLines rows={l.money} />
                        <Note>{l.note}</Note>
                      </div>
                    </>
                  )}
                </Section>
              </>
            ),
          },
          {
            key: "history",
            label: "How it got here",
            content: (
              <>
                <Section title="How it got here" meta={(p) => p.arrival.meta} data={sections.panels} pending={pending}>
                  {(p) => (
                    <div className="iv-panels">
                      <div>
                        <b className="stk-cap">How it came</b>
                        <Kv rows={p.arrival.rows} />
                      </div>
                      <div>
                        <b className="stk-cap">Linked {p.matching.meta}</b>
                        <Kv rows={p.matching.rows} />
                        <Note tight>{p.matching.note}</Note>
                      </div>
                    </div>
                  )}
                </Section>
              </>
            ),
          },
        ]}
      />

    </>
  )
}

const ChangeIngredient = dynamic(() => import("./change-ingredient").then((m) => m.ChangeIngredient), { ssr: false })

/** The lines, each with a way to say its ingredient is wrong. */
function LinesTable({ lines, vendor }: { lines: InvoiceLines; vendor: string }) {
  const href = useScopedHref()
  const [open, setOpen] = useState<string | null>(null)
  const line = open === null ? undefined : lines.linkable[open]
  const withChange = (row: Row): Row => {
    const own = lines.linkable[row.key ?? ""]
    if (!own) return row
    return {
      ...row,
      cells: {
        ...row.cells,
        matched: {
          v: (
            <>
              {own.item && own.itemId ? <Link className="ct-namelink" href={href(itemHref(own.itemId))}>{own.item}</Link> : (own.item ?? "Not linked")}
              <br />
              <button type="button" className="iv-change" aria-label={`${own.item ? "Wrong ingredient? Change it" : "Link it"}: ${own.billed}`} onClick={() => setOpen(row.key ?? null)}>
                {own.item ? "Wrong? Change it" : "Link it"}
              </button>
            </>
          ),
          ...(own.item ? {} : { cls: "hot" }),
        },
      },
    }
  }
  return (
    <div className="stk-printed">
      <Table columns={LINE_COLUMNS} rows={lines.rows.map(withBillNotes).map(withChange)} />
      {line ? <ChangeIngredient {...line} vendor={vendor} onClose={() => setOpen(null)} /> : null}
    </div>
  )
}

/** Whether the lines add up to the paper, then what each of them comes to. */
function Figures({ head }: { head: InvoiceHead }) {
  const [printed, lines, gap, flagged, status] = head.cells
  const even = gap.value === "—"
  return (
    <div className="stk-head">
      <Answer>
        {even ? (
          <>The lines add up to the bill, <b>{printed.value}</b>.</>
        ) : (
          <>The lines come to <b>{gap.value}</b> {gap.delta}.</>
        )}
        <small>{head.sub}</small>
      </Answer>
      <BigNumbers>
        <BigNumber label={printed.label} value={String(printed.value)} vs={{ change: "", tone: "flat", against: printed.delta ?? "" }} />
        <BigNumber label="Our lines come to" value={String(lines.value)} vs={{ change: "", tone: "flat", against: lines.delta ?? "" }} />
        <BigNumber label="Difference" value={even ? "None" : String(gap.value)} vs={{ change: "", tone: "flat", against: gap.delta ?? "" }} />
        <BigNumber label={flagged.label} value={String(flagged.value)} vs={{ change: "", tone: "flat", against: `${flagged.delta}. ${status.delta}` }} />
      </BigNumbers>
    </div>
  )
}

/** Each line's amount and price, with the bill's own figures small under them where they differ. */
function withBillNotes(row: Row): Row {
  const { qty, qtyNote, price, priceNote } = row.cells
  return { ...row, cells: { ...row.cells, qty: withNote(qty, qtyNote), price: withNote(price, priceNote) } }
}

function withNote(value: Row["cells"][string], note: Row["cells"][string]): Row["cells"][string] {
  if (typeof value !== "string" || typeof note !== "string" || note === "") return value
  return {
    v: (
      <>
        {value}
        <br />
        <small className="ck-meta">{note}</small>
      </>
    ),
  }
}

/** The verdict and its buttons, above everything they are a verdict on. */
function DecisionBar({ lines }: { lines: InvoiceLines }) {
  const standing = invoiceStanding({ status: lines.status, gap: !lines.reconciles, isReturn: lines.isReturn })
  const noStore = standing.word === "Being read"
  return (
    <div className={`iv-decide${lines.reconciles ? "" : " iv-decide--bad"}`}>
      <div className="iv-decide__state">
        {noStore ? <Status tone="warn">No store picked</Status> : <Status tone={standing.tone}>{standing.word}</Status>}
        {lines.isReturn && standing.word !== "Credit" ? <Status tone="off">Credit</Status> : null}
      </div>
      <ReviewDecision
        invoiceId={lines.invoiceId}
        status={lines.status}
        isReturn={lines.isReturn}
        reconciles={lines.reconciles}
      />
    </div>
  )
}
