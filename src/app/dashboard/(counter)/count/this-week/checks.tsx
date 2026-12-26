"use client"

import type { PlainRow } from "@/lib/counter/adapters/inventory-plain"
import { num, qtyWords } from "@/lib/counter/inventory-plain"
import { INVENTORY_WALK_HREF } from "@/lib/counter/nav"
import { names } from "@/lib/counter/this-week"
import { useInv } from "../inventory-ui"
import { Btn, BtnLink, Check, ListHead } from "../kit/bits"
import type { ItemProps } from "./item-view"
import { useMoveAnswer } from "./use-moves"

/** What to look at, in order, before an item missing a lot is called lost. Each line says only what the figures show. */
export function Checks({ row, mine, rows, data, week, store, typed, loading, onSheet }: ItemProps & { typed: string | null; loading: boolean }) {
  const to = useInv()
  const { figs, unit } = row
  const hint = mine.hints.find((h) => h.ingredientId === row.id)
  if (figs.tag === "over") {
    return mine.latest ? (
      <Check n="!" tone="hot" title="It is left off the next order" sub="It comes back when it is running low.">
        <BtnLink href={to("/dashboard/count/order", { store: store.id })}>See the order</BtnLink>
      </Check>
    ) : null
  }
  if (figs.tag !== "missing" && !hint) return null
  const missing = figs.tag === "missing"
  const by = mine.who.by ?? "The crew"
  return (
    <>
      {missing ? <ListHead aside="In this order">Check these before you worry</ListHead> : null}
      {hint ? <Asked hint={hint} store={store.id} /> : missing ? <Elsewhere row={row} rows={rows} others={data.stores.filter((s) => s.id !== store.id)} /> : null}
      {missing ? (
        <>
          <Check
            n={2}
            title="Was it counted right?"
            sub={<>{loading ? "\u2026" : typed ? `${by} entered ${typed}.` : unit && figs.left !== null ? `${qtyWords(figs.left, unit)} left.` : null}{week.current ? null : " That inventory is closed, so it can\u2019t be changed now."}</>}
          >
            {week.current ? <BtnLink href={to(INVENTORY_WALK_HREF, { store: store.id })}>Change it</BtnLink> : <Btn onClick={onSheet}>See the sheet</Btn>}
          </Check>
          <Check
            n={3}
            tone={figs.rough ? "hot" : undefined}
            title={figs.rough ? "A bill is not checked yet" : "Is every bill in?"}
            sub={figs.rough ? "Some of what came in is from it, so this is a rough figure." : figs.bought ? `${unit ? qtyWords(figs.bought, unit) : num(figs.bought)} came in on this week\u2019s bills.` : "No bill has any of it this week."}
          >
            <BtnLink href={to("/dashboard/invoices", { store: store.id })}>Open</BtnLink>
          </Check>
          <Check n={4} title="Is the recipe right?" sub="What was sold is worked out from the recipes."><BtnLink href={to(`/dashboard/ingredients/${row.id}`, { store: store.id })}>Open</BtnLink></Check>
        </>
      ) : null}
    </>
  )
}

/** "Did this move?" on the item it is about, from either store's side. */
function Asked({ hint: h, store }: { hint: Parameters<ReturnType<typeof useMoveAnswer>["yes"]>[0]; store: string }) {
  const { yes, no, busy } = useMoveAnswer()
  const out = h.from.id === store
  return (
    <Check
      n={1}
      tone="hot"
      title={out ? `Did ${h.suggest.words} go to ${h.to.name}?` : `Did ${h.suggest.words} come from ${h.from.name}?`}
      sub={out ? `${h.to.name} has ${qtyWords(h.extra, h.unit)} more than it should.` : `${h.from.name} is missing ${qtyWords(h.missing, h.unit)}.`}
    >
      <Btn go disabled={busy} onClick={() => yes(h)}>Yes</Btn>
      <Btn disabled={busy} onClick={() => no(h)}>No</Btn>
    </Check>
  )
}

function Elsewhere({ row, rows, others }: { row: PlainRow; rows: ItemProps["rows"]; others: ItemProps["data"]["stores"] }) {
  if (others.length === 0) return null
  const at = others.map((s) => ({ s, f: rows[s.id]?.rows.find((r) => r.id === row.id)?.figs }))
  const extra = at.filter((x) => (x.f?.extra ?? 0) > 0)
  const blind = at.filter((x) => !x.f || x.f.tag === "cant").map((x) => x.s)
  const more = extra[0]
  if (more) {
    return <Check n={1} tone="hot" title={`${more.s.name} has ${row.unit ? qtyWords(more.f!.extra!, row.unit) : num(more.f!.extra!)} extra`} sub="If some of it went there, add the move below." />
  }
  if (blind.length === others.length) return <Check n={1} title="Did it go to another store?" sub={`${names(blind)} can\u2019t be checked for this week.`} />
  if (blind.length > 0) return <Check n={1} title={`No extra at ${names(others.filter((s) => !blind.includes(s)))}`} sub={`${names(blind)} can\u2019t be checked for this week.`} />
  return <Check n={1} tone="ok" title="No other store has extra" sub="Nothing says it moved." />
}
