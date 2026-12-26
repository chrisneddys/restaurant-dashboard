"use client"

import { IntentLink as Link } from "@/components/counter/shell/intent-link"
import { BigNumber, BigNumbers, Button, ButtonLink } from "@/components/counter/ui"
import { undoAutoLink } from "@/lib/counter/actions/matcher"
import type { MatcherLeftovers } from "@/lib/counter/adapters/matcher"
import { money } from "@/lib/counter/format"
import { useActWithError } from "./matcher-ui"

/** The Matcher's second tab: what it did by itself and what it leaves for a person. Its own file, so the first tab's page does not carry it. */

/* -- new products and fees -------------------------------------------- */

/** One automatic link, with its Undo. */
function AutoLinkRow({ row }: { row: MatcherLeftovers["autoLinks"][number] }) {
  const { act, stateOf, errorOf } = useActWithError()
  const failed = errorOf(row.id)
  return (
    <li>
      <span>
        <strong>{row.product}</strong>
        <small className="mt-sub">
          {row.vendor} · {row.made ? "made a new item" : `linked to ${row.item}`} · {row.lines} {row.lines === 1 ? "line" : "lines"} ·{" "}
          {row.when}
        </small>
        {failed ? <span className="mt-err">{failed}</span> : null}
      </span>
      <Button
        variant="quiet"
        state={stateOf(row.id)}
        doneLabel="Undone"
        onClick={() =>
          act(row.id, async () => {
            const r = await undoAutoLink({ decisionId: row.id })
            return r.ok ? { ok: true } : r
          }, { done: "Undone" })
        }
      >
        Undo
      </Button>
    </li>
  )
}

export function MatcherLeftoversBlock({ data, phone = false }: { data: MatcherLeftovers; phone?: boolean }) {
  const s = data.summary
  const inbox = phone ? "/m/ingredients" : "/dashboard/ingredients"
  const invoiceHref = (id: string) => (phone ? `/m/invoices/${id}` : `/dashboard/invoices/${id}`)
  return (
    <div className="mt-left">
      {data.statements.length > 0 ? (
        <div className="mt-warn" role="note">
          <strong>
            {data.statements.length === 1 ? "1 invoice looks like a statement" : `${data.statements.length} invoices look like statements`}
          </strong>
          <p className="mt-cap">
            Every line on it is an invoice number, so its total is counted as a purchase it may not be. Open it and reject it if it is a
            statement.
          </p>
          <ul className="mt-newlist">
            {data.statements.map((st) => (
              <li key={st.id}>
                <Link href={invoiceHref(st.id)}>
                  {st.vendor} {st.number}
                </Link>
                <span className="mt-amt">{st.total}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {data.autoLinks.length > 0 ? (
        <>
          <p className="mt-cap">Done by itself, newest first. Undo puts the lines back and stops it doing that again.</p>
          <ul className="mt-newlist">
            {data.autoLinks.map((a) => (
              <AutoLinkRow key={a.id} row={a} />
            ))}
          </ul>
        </>
      ) : null}
      <BigNumbers>
        <BigNumber label="New products" value={String(s.newProducts)} vs={{ change: "", tone: "flat", against: `${s.newLines} lines, ${money(s.newSpend)}` }} />
        <BigNumber label="Fees" value={money(s.feeSpend)} vs={{ change: "", tone: "flat", against: `${s.feeLines} delivery, fuel and deposit lines` }} />
      </BigNumbers>
      <p className="mt-cap">
        These are close to one of your items but not close enough to be sure, so the Matcher leaves them for you. Products that
        look like none of your items get a new item by themselves. Fees are left unlinked on purpose.
      </p>
      {data.newProducts.length > 0 ? (
        <ul className="mt-newlist">
          {data.newProducts.map((n) => (
            <li key={n.key}>
              <span>
                <strong>{n.name}</strong>
                <small className="mt-sub">
                  {n.vendor} · {n.lines} {n.lines === 1 ? "line" : "lines"}
                </small>
              </span>
              <span className="mt-amt">{n.spend}</span>
            </li>
          ))}
        </ul>
      ) : null}
      <ButtonLink href={inbox} variant="primary">
        Open the review inbox
      </ButtonLink>
    </div>
  )
}
