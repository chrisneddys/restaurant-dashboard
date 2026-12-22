"use client"

import { useId, useMemo, useState } from "react"
import { IntentLink as Link } from "@/components/counter/shell/intent-link"
import { usePathname, useSearchParams } from "next/navigation"
import { Chart } from "@/components/counter"
import { ModalDialog } from "@/components/counter/modal-dialog"
import {
  Answer,
  BigNumber,
  BigNumbers,
  Button,
  ButtonLink,
  ButtonRow,
  Freshness,
  PageTabs,
  Rows,
  Status,
  useAct,
  type RowsColumn,
  type StatusTone,
  MoreText,
} from "@/components/counter/ui"
import { linkMatcherLines, undoAutoLink } from "@/lib/counter/actions/matcher"
import { money } from "@/lib/counter/format"
import { perUnitText } from "@/lib/counter/matcher-format"
import { type DiveData, type DiveLogRow, type DiveVendorRow, type ShelfItem, type TagKind } from "@/lib/counter/matcher"
import type { MatcherHead, MatcherLeftovers, MatcherShelf } from "@/lib/counter/adapters/matcher"
import { phoneHref } from "@/lib/phone-routes"

/**
 * The Matcher shelf's blocks, the same on the desk and the phone: the plain
 * answer, the shelf of items with a tag per vendor, the selected item's deep
 * dive and the "new products" counts. Every figure and word comes from
 * `@/lib/counter/matcher`; these only draw. Styles: `counter-matcher.css`.
 */

const SHELF_ROWS = 8

const KIND_WORDS: Record<TagKind, string> = {
  linked: "Linked",
  link: "Would link",
  held: "Held",
  question: "Question",
}
const KIND_TONE: Record<TagKind, StatusTone> = { linked: "off", link: "good", held: "bad", question: "warn" }
/** Chart colours, as token references; a look-alike is dashed. */
const LINKED_COLOURS = ["var(--ink)", "var(--ink-3)", "var(--signal)"]
const KIND_COLOUR: Record<Exclude<TagKind, "linked">, string> = { link: "var(--good)", held: "var(--bad)", question: "var(--warn)" }

/* -- head ------------------------------------------------------------- */

export function MatcherHeadBlock({ head }: { head: MatcherHead }) {
  return (
    <>
      <Answer>{head.answer}</Answer>
      <BigNumbers>
        {head.figures.map((f) => (
          <BigNumber key={f.label} label={f.label} value={f.value} vs={{ change: "", tone: "flat", against: f.sub }} />
        ))}
      </BigNumbers>
      <Freshness />
    </>
  )
}

/* -- shelf ------------------------------------------------------------ */

function useItemHref() {
  const pathname = usePathname()
  const search = useSearchParams()
  return (id: string) => {
    const next = new URLSearchParams(search.toString())
    next.set("item", id)
    next.delete("view")
    return `${pathname}?${next.toString()}`
  }
}

export function ItemPicture({ photo, initial, size }: { photo: string | null; initial: string; size: number }) {
  return photo ? (
    // Small illustrations served as they are, lazy and sized, like the other shelf pictures.
    <img className="mt-pic" src={photo} alt="" width={size} height={size} loading="lazy" decoding="async" />
  ) : (
    <span className="mt-pic mt-pic--blank" style={{ inlineSize: size, blockSize: size }} aria-hidden>
      {initial}
    </span>
  )
}

function ShelfTile({ item, href, selected }: { item: ShelfItem; href: string; selected: boolean }) {
  return (
    <Link className="mt-item" href={href} scroll={false} aria-current={selected ? "true" : undefined}>
      <ItemPicture photo={item.photo} initial={item.initial} size={84} />
      <strong className="mt-item__name">{item.name}</strong>
      <span className="mt-tags">
        {item.tags.slice(0, 4).map((t) => (
          <span key={t.key} className="mt-tag" data-kind={t.kind}>
            {t.text}
          </span>
        ))}
        {item.tags.length > 4 ? <span className="mt-tag">+{item.tags.length - 4} more</span> : null}
      </span>
    </Link>
  )
}

export function MatcherShelfBlock({ shelf }: { shelf: MatcherShelf }) {
  const [query, setQuery] = useState("")
  const [all, setAll] = useState(false)
  const href = useItemHref()
  const q = query.trim().toLowerCase()
  const matches = useMemo(() => (q ? shelf.items.filter((i) => i.search.includes(q)) : shelf.items), [q, shelf.items])
  const shown = all ? matches : matches.slice(0, SHELF_ROWS)
  const waiting = shelf.items.filter((i) => i.kind === "decide").length

  return (
    <div className="mt-shelfwrap">
      <div className="mt-shelfbar">
        <label className="search mt-search">
          <input
            type="search"
            value={query}
            placeholder="Find an item or a vendor"
            aria-label="Find an item or a vendor"
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        <span className="mt-shelfnote">
          {waiting > 0 ? `${waiting} ${waiting === 1 ? "item has" : "items have"} a look-alike waiting, shown first.` : "Nothing waiting to link."}
        </span>
      </div>
      {shown.length === 0 ? (
        <p className="mt-none">No item matches “{query}”.</p>
      ) : (
        <div className="mt-shelf" role="list" aria-label="Your items">
          {shown.map((item) => (
            <div role="listitem" key={item.id}>
              <ShelfTile item={item} href={href(item.id)} selected={item.id === shelf.selectedId} />
            </div>
          ))}
        </div>
      )}
      {matches.length > SHELF_ROWS ? (
        <ButtonRow>
          <Button variant="quiet" onClick={() => setAll((v) => !v)}>
            {all ? "Show fewer" : `Show all ${matches.length}`}
          </Button>
        </ButtonRow>
      ) : null}
    </div>
  )
}

/* -- link ------------------------------------------------------------- */

/**
 * "Link" on a look-alike. A plain look-alike links on the tap; a held one or a
 * question opens a confirm that says what is wrong first, because linking
 * moves food cost.
 */
export function MatcherLinkButton({ itemId, itemName, row }: { itemId: string; itemName: string; row: DiveVendorRow }) {
  const { act, stateOf, errorOf } = useActWithError()
  const [asking, setAsking] = useState(false)
  const titleId = useId()
  if (row.kind === "linked" || row.lineIds.length === 0) return null
  const key = row.key
  const run = () => {
    setAsking(false)
    act(key, async () => {
      const r = await linkMatcherLines({ itemId, lineIds: row.lineIds })
      return r.ok ? { ok: true } : r
    }, { done: "Linked" })
  }
  const failed = errorOf(key)
  return (
    <>
      {row.kind === "link" ? (
        <Button variant="primary" state={stateOf(key)} doneLabel="Linked" onClick={run}>
          Link
        </Button>
      ) : (
        <Button state={stateOf(key)} doneLabel="Linked" onClick={() => setAsking(true)}>
          Check and link
        </Button>
      )}
      {row.kind === "link" ? <span className="mt-cap">Also links older and future lines with the same item code or name.</span> : null}
      {failed ? <span className="mt-err">{failed}</span> : null}
      {asking ? (
        <ModalDialog className="mt-dialog" onClose={() => setAsking(false)} aria-labelledby={titleId}>
          <h2 id={titleId} className="mt-dialog__title">
            {row.kind === "held" ? "This price is held" : "Check this before linking"}
          </h2>
          <p>
            {row.vendor} “{row.billedAs}”, {row.lines} {row.lines === 1 ? "line" : "lines"} ({money(row.spend, { cents: true })}).
          </p>
          <p className="mt-dialog__problem">{row.problem}</p>
          <p>
            Linking it to {itemName} counts these lines in its food cost, along with any older unlinked lines that carry the same
            item code or name, and every future invoice links the same way. Check the pack on the invoice first.
          </p>
          <ButtonRow>
            <Button variant="plain" onClick={run}>
              Link anyway
            </Button>
            <Button variant="quiet" onClick={() => setAsking(false)}>
              Not now
            </Button>
          </ButtonRow>
        </ModalDialog>
      ) : null}
    </>
  )
}

function useActWithError() {
  const a = useAct()
  const [errors, setErrors] = useState<Record<string, string>>({})
  return {
    stateOf: a.stateOf,
    errorOf: (key: string) => errors[key] ?? null,
    act: (key: string, work: Parameters<typeof a.act>[1], opts: { done?: string } = {}) => {
      setErrors((e) => ({ ...e, [key]: "" }))
      a.act(key, work, { ...opts, onFailed: (error) => setErrors((e) => ({ ...e, [key]: error })) })
    },
  }
}

/* -- deep dive -------------------------------------------------------- */

function vendorColumns(dive: DiveData): RowsColumn<DiveVendorRow>[] {
  return [
    {
      key: "vendor",
      label: "Vendor",
      slot: "title",
      render: (r) => (
        <>
          <strong>{r.vendor}</strong>
          <small className="mt-sub">
            {r.billedAs} · {r.lines} {r.lines === 1 ? "line" : "lines"}, {money(r.spend)}
          </small>
        </>
      ),
    },
    { key: "pack", label: "Pack", slot: "detail", render: (r) => r.pack },
    {
      key: "price",
      label: `Price ${dive.unitWords}`,
      slot: "amount",
      align: "end",
      render: (r) => (
        <span className={r.cheapest ? "mt-best" : undefined}>
          {r.priceText}
          {r.cheapest ? <small className="mt-sub mt-best">Cheapest</small> : null}
        </span>
      ),
    },
    { key: "last", label: "Last bought", slot: "detail", render: (r) => r.last },
    {
      key: "status",
      label: "Status",
      slot: "status",
      render: (r) => (
        <span className="mt-statuscell">
          <Status tone={KIND_TONE[r.kind]} plain>
            {KIND_WORDS[r.kind]}
          </Status>
          <MatcherLinkButton itemId={dive.id} itemName={dive.name} row={r} />
          {r.storeless > 0 ? (
            <small className="mt-sub">
              {r.storeless} {r.storeless === 1 ? "line has" : "lines have"} no store yet and stay unlinked
            </small>
          ) : null}
        </span>
      ),
    },
  ]
}

const LOG_COLUMNS: RowsColumn<DiveLogRow>[] = [
  { key: "when", label: "Linked", slot: "detail", render: (r) => r.when },
  {
    key: "line",
    label: "Invoice line",
    slot: "title",
    render: (r) => (
      <>
        <strong>{r.vendor}</strong> <span className="mt-sub">“{r.billedAs}”</span>
      </>
    ),
  },
  { key: "how", label: "How", slot: "status", render: (r) => r.how },
  { key: "lines", label: "Lines", slot: "amount", align: "end", render: (r) => r.lines },
]

function PriceHistory({ dive, compact }: { dive: DiveData; compact: boolean }) {
  if (dive.series.length === 0) {
    return <p className="mt-none">No line for this item could be priced {dive.unitWords} in these months.</p>
  }
  let linkedIndex = 0
  const series = dive.series.map((s) => ({
    name: s.name,
    data: s.data,
    color: s.kind === "linked" ? LINKED_COLOURS[linkedIndex++ % LINKED_COLOURS.length] : KIND_COLOUR[s.kind],
    dash: s.kind !== "linked",
  }))
  return (
    <>
      <p className="mt-cap">Price {dive.unitWords}, by vendor, average for each month. Solid is linked today; dashed is a look-alike not linked yet.</p>
      <Chart type="line" h={compact ? 150 : 220} labels={dive.months} series={series} legend fmt={perUnitText} alt={`Price ${dive.unitWords} by vendor and month`} />
    </>
  )
}

function SpendBars({ dive, compact }: { dive: DiveData; compact: boolean }) {
  return (
    <>
      <p className="mt-cap">
        What you spent on this item each month, from invoices already linked. {money(dive.spendTotal)} since {dive.months[0]}; this month so far.
      </p>
      <Chart type="bars" h={compact ? 130 : 180} zero labels={dive.months} series={[{ name: "Spend", data: dive.spend, color: "var(--ink)" }]} alt="Spend by month" />
    </>
  )
}

function Extras({ dive, phone }: { dive: DiveData; phone: boolean }) {
  const desk = `/dashboard/ingredients/${dive.id}`
  return (
    <div className="mt-extras">
      <div>
        <p className="mt-cap">Used in</p>
        {dive.uses.length === 0 ? (
          <p className="mt-none">No recipe uses it.</p>
        ) : (
          <p className="mt-uses">
            {dive.uses.slice(0, 8).join(", ")}
            {dive.uses.length > 8 ? ` and ${dive.uses.length - 8} more` : ""}
          </p>
        )}
      </div>
      <div>
        <p className="mt-cap">On hand, last count</p>
        {dive.onHand.length === 0 ? (
          <p className="mt-none">Not counted yet.</p>
        ) : (
          <p className="mt-uses">
            {dive.onHand.map((o) => `${o.store}: ${Number(o.qty.toFixed(2)).toLocaleString("en-US")} ${dive.unit ?? ""} (${o.at})`).join(" · ")}
          </p>
        )}
      </div>
      <ButtonLink href={phone ? phoneHref(desk) : desk}>Open the item page</ButtonLink>
    </div>
  )
}

export function MatcherDiveBlock({ dive, phone = false }: { dive: DiveData; phone?: boolean }) {
  const look = dive.vendors.filter((v) => v.kind !== "linked").length
  return (
    <div className="mt-dive">
      <div className="mt-dh">
        <ItemPicture photo={dive.photo} initial={dive.initial} size={phone ? 64 : 84} />
        <div>
          <h3 className="mt-dh__name">{dive.name}</h3>
          <p className="mt-sub">
            {[dive.category, `${dive.vendors.length} ${dive.vendors.length === 1 ? "vendor" : "vendors"}`, look > 0 ? `${look} not linked yet` : null]
              .filter(Boolean)
              .join(" · ")}
          </p>
        </div>
        <div className="mt-stats">
          <div>
            <b>{dive.now ? perUnitText(dive.now.price) : "—"}</b>
            <span>{dive.now ? `${dive.unitWords} on ${dive.now.at}, from ${dive.now.vendor}` : "no priced line yet"}</span>
          </div>
          {dive.cheapest ? (
            <div>
              <b className="mt-best">{perUnitText(dive.cheapest.price)}</b>
              <span>
                cheapest: {dive.cheapest.vendor}
                {dive.cheapest.kind === "link" ? ", once linked" : ""}
              </span>
            </div>
          ) : null}
        </div>
      </div>
      {dive.insight ? <p className="mt-say"><MoreText>{dive.insight}</MoreText></p> : null}
      <PageTabs
        label="About this item"
        param="view"
        tabs={[
          { key: "price", label: "Prices", content: <PriceHistory dive={dive} compact={phone} /> },
          {
            key: "vendors",
            label: `Vendors (${dive.vendors.length})`,
            content: <Rows columns={vendorColumns(dive)} rows={dive.vendors} rowKey={(r) => r.key} caption="Every vendor that sells this, linked or not" />,
          },
          { key: "spend", label: "Spend", content: <SpendBars dive={dive} compact={phone} /> },
          {
            key: "log",
            label: "Log",
            content:
              dive.log.length === 0 ? (
                <p className="mt-none">
                  No link dates in these months.
                  {dive.unloggedLines > 0 ? ` ${dive.unloggedLines} lines were linked as they arrived, before links were dated.` : ""}
                </p>
              ) : (
                <>
                  <Rows columns={LOG_COLUMNS} rows={dive.log.slice(0, 8)} rowKey={(r) => r.key} caption="Links made for this item" />
                  <p className="mt-cap">
                    {dive.log.length > 8 ? `Newest 8 of ${dive.log.length}. ` : ""}
                    {dive.unloggedLines > 0 ? `${dive.unloggedLines} more lines carry no link date.` : ""}
                  </p>
                </>
              ),
          },
        ]}
      />
      <Extras dive={dive} phone={phone} />
    </div>
  )
}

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
