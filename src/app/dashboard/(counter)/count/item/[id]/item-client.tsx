"use client"

import { Section, useCounterTransition } from "@/components/counter"
import type { SectionSources } from "@/lib/counter/adapters/types"
import type { ItemOne, ItemSections, ItemStoreBar, ItemView } from "@/lib/counter/adapters/inventory-item"
import { rowCantTellSay } from "@/lib/counter/inventory-home"
import { daysLeftSay, daysLeftShare } from "@/lib/counter/days-left"
import { ButtonLink, ButtonRow, Status } from "@/components/counter/ui"
import { FigureSkeleton, HOME, Photo, Rise, Screen, ScreenSays, useInv } from "../../inventory-ui"
import { plainUnits } from "../../../operations/stock-ui"
import { Breakdown } from "../../breakdown"

/**
 * Inventory — one item, in the item sheet's design: the photo and the plain
 * name, then what the shelf holds here, what went missing since the last
 * inventory, its line on To order (the same board To order reads, so the two
 * cannot disagree), and the same item at every store. One back link, to
 * Inventory; the store is the store bar's.
 */
export function ItemClient({ sections }: { sections: SectionSources<ItemSections> }) {
  const { pending } = useCounterTransition()
  return (
    <Screen title="Item" leaf="Item">
      <Section bare title="Item" data={sections.item} pending={pending} placeholder={<Loading />}>
        {(d) => (d ? <Item data={d} /> : null)}
      </Section>
    </Screen>
  )
}

function Loading() {
  return (
    <>
      <span className="sr-only" role="status">Loading</span>
      <div className="ih-sheet__top"><span className="ih-img ih-img--lg" /><div className="ih-row__main"><FigureSkeleton /></div></div>
      <div className="ih-card ih-pad"><FigureSkeleton /></div>
      <div className="ih-card ih-pad"><FigureSkeleton /></div>
    </>
  )
}

const money = (n: number) => `$${Math.round(Math.abs(n)).toLocaleString("en-US")}`
const num = (n: number) => (Math.abs(n) < 10 ? Math.round(n * 10) / 10 : Math.round(n)).toLocaleString("en-US")

function Item({ data }: { data: ItemView }) {
  const to = useInv()
  if (!data.item) {
    return (
      <>
        <ScreenSays meta="Not on the list" />
        <div className="ih-note">
          <p className="ih-mid">Not on the inventory list</p>
          <p className="ih-body">This item is not on your inventory list, or it was taken off it.</p>
        </div>
        <ButtonRow><ButtonLink href={to(`${HOME}/setup`)}>Sizes and list</ButtonLink></ButtonRow>
      </>
    )
  }
  const item = data.item
  const one = data.one
  return (
    <div className="ih-cols2">
      <ScreenSays meta={one ? one.store.name : "All stores"} />
      <div>
        <Rise className="ih-sheet__top">
          <Photo rawName={item.fullName} name={item.name} ingredientId={item.id} hasPhoto={item.hasPhoto} lg />
          <div className="ih-sheet__toptext">
            <h3 className="ih-lg">{item.name}</h3>
            <span className="ih-body">{item.areas}</span>
          </div>
        </Rise>
        {one ? <Shelf one={one} /> : <Across data={data} />}
        {one ? <Since one={one} /> : null}
      </div>
      <div>
        {one ? <OnOrder one={one} /> : null}
        <Stores rows={data.byStore} current={one?.store.id ?? null} />
      </div>
    </div>
  )
}

/** What this store's latest inventory found of it, or why there is no amount. */
function Shelf({ one }: { one: ItemOne }) {
  const to = useInv()
  const first = one.lines[0] ?? null
  const unsized = one.lines.some((l) => l.notValuedWhy === "size")
  const recount = one.lines.some((l) => l.notValuedWhy === "boxes")
  const days = one.lines.find((l) => l.daysLeft !== null)?.daysLeft ?? null
  const typed = [...new Set(one.lines.map((l) => l.typed).filter(Boolean))].join(" · ")
  if (!first || first.state === "not_counted" || !one.counted) {
    return (
      <Rise i={1} className="ih-card ih-pad">
        <span className="ih-cap">On the shelf</span>
        <p className="ih-lg">Not on an inventory here yet</p>
        <p className="ih-body">
          {one.skip ? "Skip this week's inventory is on, so inventories from the last 7 days are left out. " : ""}
          A blank is not a zero, so there is no amount, no dollars and nothing to order from yet.
        </p>
        <ButtonRow><ButtonLink href={to(`${HOME}/walk`, { store: one.store.id })}>Do {one.store.name}&rsquo;s inventory</ButtonLink></ButtonRow>
      </Rise>
    )
  }
  return (
    <Rise i={1} className="ih-card ih-pad">
      <span className="ih-cap">Inventory of {one.counted}</span>
      <div className="ih-headrow">
        <b className="ih-lg">{unsized || recount ? "Not valued yet" : (one.amount ?? typed ?? "Entered")}</b>
        {one.worth !== null && !unsized && !recount ? <span className="ih-body">worth about <b className="ih-ink">{money(one.worth)}</b></span> : null}
      </div>
      {typed ? <p className="ih-body">Entered as {typed}{one.sizes.length > 0 ? ` · ${one.sizes.join(" · ")}` : ""}</p> : null}
      {unsized ? (
        <>
          <p className="ih-body">A box on this inventory has no size, so there is no amount or dollars until it has one.</p>
          <ButtonRow><ButtonLink href={to(`${HOME}/setup`)}>Set sizes</ButtonLink></ButtonRow>
        </>
      ) : recount ? (
        <p className="ih-body">A size or a box was changed after this inventory, so what was entered can&rsquo;t be turned into an amount. Do it again and it is valued.</p>
      ) : null}
      {days !== null ? (
        <span className={`ih-days ${days < 1 ? "ih-days--now" : "ih-days--soon"}`}>
          <span className="ih-days__bar"><i style={{ width: `${Math.round(daysLeftShare(days) * 100)}%` }} /></span>
          {daysLeftSay(days)}
        </span>
      ) : null}
      {days !== null && one.perDay ? <p className="ih-body">At about {one.perDay} a day, from what sold.</p> : null}
    </Rise>
  )
}

/**
 * Between the store's last two inventories: where every pound went, line by
 * line (`Breakdown`), from the same row Not accounted for lists. A row the app
 * can't do the sum for says why instead, and is in neither of that screen's figures.
 */
function Since({ one }: { one: ItemOne }) {
  const g = one.gap
  const cant = g ? rowCantTellSay(g.row) : ""
  return (
    <Rise i={2} className="ih-card">
      <section className="ih-pad" aria-label="Since the last inventory">
      <span className="ih-cap">Since the last inventory</span>
      {!g ? (
        <p className="ih-body">
          {one.gapWhy === "one_count"
            ? `${one.store.name} needs two finished inventories before anything can be compared.`
            : `This item was not on both of ${one.store.name}'s last two inventories with every box sized, so there is nothing to compare yet.`}
        </p>
      ) : g.row.untold || g.row.expected === null ? (
        <>
          <p className="ih-mid">{g.from} → {g.to}: can&rsquo;t tell</p>
          <p className="ih-body">{cant.charAt(0).toUpperCase()}{cant.slice(1)}, so it is left out of both figures on Not accounted for. Found {num(g.row.found)} {g.row.unit} on {g.to}.</p>
        </>
      ) : (
        <Breakdown row={g.row} from={g.from} to={g.to} unit={g.row.unit} box={one.box} />
      )}
      </section>
    </Rise>
  )
}

/** Its line on To order: the same board To order and the home list read. */
function OnOrder({ one }: { one: ItemOne }) {
  const to = useInv()
  const o = one.ordering
  return (
    <Rise i={3} className="ih-card ih-pad">
      <div className="ih-headrow">
        <span className="ih-cap">On To order</span>
        <ButtonLink variant="quiet" href={to(`${HOME}/store/${one.store.id}`, { store: null, tab: "order" })}>To order</ButtonLink>
      </div>
      {one.order ? (
        <p className="ih-mid">{one.order.amount} from {one.order.vendor}{one.order.out ? <span className="ih-body"> · out now by the numbers</span> : null}</p>
      ) : (
        <p className="ih-body">{one.orderWhy ?? "Not on To order."}</p>
      )}
      {o ? <p className="ih-body">Usually {plainUnits(o.amount)}, {o.every === "Once" ? "once in 8 weeks" : o.every === "Daily" ? "daily" : `every ${o.every}`}, arriving {o.usually}, from {o.vendor}.</p> : <p className="ih-body">No invoice for it at {one.store.name} in the last 8 weeks.</p>}
    </Rise>
  )
}

/** Every store's latest inventory of it. One from before this week, beside this week's, is marked as older. */
function Stores({ rows, current }: { rows: ItemStoreBar[]; current: string | null }) {
  if (rows.length < 2) return null
  return (
    <div className="ih-card ih-rows" aria-label="Every store">
      <div className="ih-row ih-row--cap"><span className="ih-cap">Every store · latest inventory</span></div>
      {rows.map((s) => (
        <div key={s.id} className="ih-row" data-current={s.id === current ? "" : undefined}>
          <div className="ih-row__main">
            <b className="ih-mid">{s.name}</b>
            <span className="ih-body">
              {s.why === "not_counted"
                ? s.skip ? "Skipping this week's inventory: not on one from before" : "Never on a finished inventory here"
                : `${s.day ?? ""}${s.typed ? ` · ${s.typed}` : ""}`}
            </span>
          </div>
          <span className="ih-row__end">
            <b className="ih-mid">{s.amount ?? (s.why === "no_size" ? "No size yet" : "—")}</b>
            {s.older ? <Status tone="off">Older inventory</Status> : null}
          </span>
        </div>
      ))}
    </div>
  )
}

/** Every store: what the latest inventories hold, added up where each has an amount. */
function Across({ data }: { data: ItemView }) {
  const n = data.byStore.length
  return (
    <Rise i={1} className="ih-card ih-pad">
      <span className="ih-cap">{data.across ? `On the shelf · ${data.across.stores} of ${n} stores` : `On the shelf · ${n} stores`}</span>
      <b className="ih-lg">{data.across ? data.across.amount : data.byStore.some((s) => s.why !== "not_counted") ? "Not valued yet" : "Not on an inventory yet"}</b>
      <p className="ih-body">
        {data.across
          ? data.across.stores < n ? "A store that has not entered it, or has a box with no size, is not added in." : "Every store's own latest inventory, added up."
          : "Pick a store in the store bar for days left, what went missing and its line on To order."}
      </p>
    </Rise>
  )
}
