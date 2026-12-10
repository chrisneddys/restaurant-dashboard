"use client"

import Link from "next/link"
import { Section, useCounterTransition } from "@/components/counter"
import type { SectionSources } from "@/lib/counter/adapters/types"
import type { ItemOne, ItemSections, ItemStoreBar, ItemView } from "@/lib/counter/adapters/inventory-item"
import { CANT_TELL_SAY } from "@/lib/counter/gap-picture"
import { daysLeftSay, daysLeftShare } from "@/lib/counter/days-left"
import { FigureSkeleton, HOME, Photo, Pill, Rise, Screen, ScreenSays, useInv } from "../../inventory-ui"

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
          <p className="ih-t16">Not on the inventory list</p>
          <p className="ih-t14">This item is not on your inventory list, or it was taken off it.</p>
        </div>
        <Link className="ih-btn" href={to(`${HOME}/setup`)}>Sizes and list</Link>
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
          <Photo rawName={item.fullName} name={item.name} lg />
          <div className="ih-sheet__toptext">
            <h3 className="ih-t20">{item.name}</h3>
            <span className="ih-t14">{item.areas}</span>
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
        <p className="ih-t20">Not on an inventory here yet</p>
        <p className="ih-t14">
          {one.skip ? "Skip this week's inventory is on, so inventories from the last 7 days are left out. " : ""}
          A blank is not a zero, so there is no amount, no dollars and nothing to order from yet.
        </p>
        <Link className="ih-btn" href={to(`${HOME}/walk`, { store: one.store.id })}>Do {one.store.name}&rsquo;s inventory</Link>
      </Rise>
    )
  }
  return (
    <Rise i={1} className="ih-card ih-pad">
      <span className="ih-cap">Inventory of {one.counted}</span>
      <div className="ih-headrow">
        <b className="ih-t20">{unsized || recount ? "Not valued yet" : (one.amount ?? typed ?? "Entered")}</b>
        {one.worth !== null && !unsized && !recount ? <span className="ih-t14">worth about <b className="ih-ink">{money(one.worth)}</b></span> : null}
      </div>
      {typed ? <p className="ih-t14">Entered as {typed}{one.sizes.length > 0 ? ` · ${one.sizes.join(" · ")}` : ""}</p> : null}
      {unsized ? (
        <>
          <p className="ih-t14">A box on this inventory has no size, so there is no amount or dollars until it has one.</p>
          <Link className="ih-btn" href={to(`${HOME}/setup`)}>Set sizes</Link>
        </>
      ) : recount ? (
        <p className="ih-t14">A size or a box was changed after this inventory, so what was entered can&rsquo;t be turned into an amount. Do it again and it is valued.</p>
      ) : null}
      {days !== null ? (
        <span className={`ih-days ${days < 1 ? "ih-days--now" : "ih-days--soon"}`}>
          <span className="ih-days__bar"><i style={{ width: `${Math.round(daysLeftShare(days) * 100)}%` }} /></span>
          {daysLeftSay(days)}
        </span>
      ) : null}
      {days !== null && one.perDay ? <p className="ih-t14">At about {one.perDay} a day, from what sold.</p> : null}
    </Rise>
  )
}

/** Between the store's last two inventories: expected against found, in words, as Not accounted for says it. */
function Since({ one }: { one: ItemOne }) {
  const g = one.gap
  return (
    <Rise i={2} className="ih-card">
      <section className="ih-pad" aria-label="Since the last inventory">
      <span className="ih-cap">Since the last inventory</span>
      {!g ? (
        <p className="ih-t14">
          {one.gapWhy === "one_count"
            ? `${one.store.name} needs two finished inventories before anything can be compared.`
            : `This item was not on both of ${one.store.name}'s last two inventories with every box sized, so there is nothing to compare yet.`}
        </p>
      ) : g.row.untold ? (
        <>
          <p className="ih-t16">{g.from} → {g.to}: can&rsquo;t tell</p>
          <p className="ih-t14">{CANT_TELL_SAY.charAt(0).toUpperCase()}{CANT_TELL_SAY.slice(1)}, so it is left out of both figures on Not accounted for. Found {num(g.row.counted)} {g.row.unit} on {g.to}.</p>
        </>
      ) : (
        <>
          <div className="ih-headrow">
            <b className="ih-t16">{g.from} → {g.to}</b>
            <b className="ih-t16">
              {g.verdict === "short" ? (g.row.missingDollars !== null ? `${money(g.row.missingDollars)} short` : "Short")
                : g.verdict === "match" ? "About right" : "More than expected"}
            </b>
          </div>
          <p className="ih-t14">
            Expected {num(g.row.should)} {g.row.unit}, found {num(g.row.counted)} {g.row.unit}: what was there on {g.from}, plus deliveries, less what sales used and logged waste.
            {g.row.partial ? " Some deliveries need a case size, so expected may read low." : ""}
          </p>
        </>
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
        <Link className="ih-link" href={to(`${HOME}/orders`, { store: one.store.id })}>To order</Link>
      </div>
      {one.order ? (
        <p className="ih-t16">{one.order.amount} from {one.order.vendor}{one.order.out ? <span className="ih-t14"> · out now by the numbers</span> : null}</p>
      ) : (
        <p className="ih-t14">{one.orderWhy ?? "Not on To order."}</p>
      )}
      {o ? <p className="ih-t14">Usually {o.amount}, {o.every === "Once" ? "once in 8 weeks" : o.every === "Daily" ? "daily" : `every ${o.every}`}, arriving {o.usually}, from {o.vendor}.</p> : <p className="ih-t14">No invoice for it at {one.store.name} in the last 8 weeks.</p>}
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
            <b className="ih-t16">{s.name}</b>
            <span className="ih-t14">
              {s.why === "not_counted"
                ? s.skip ? "Skipping this week's inventory: not on one from before" : "Never on a finished inventory here"
                : `${s.day ?? ""}${s.typed ? ` · ${s.typed}` : ""}`}
            </span>
          </div>
          <span className="ih-row__end">
            <b className="ih-t16">{s.amount ?? (s.why === "no_size" ? "No size yet" : "—")}</b>
            {s.older ? <Pill tone="quiet">Older inventory</Pill> : null}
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
      <b className="ih-t20">{data.across ? data.across.amount : data.byStore.some((s) => s.why !== "not_counted") ? "Not valued yet" : "Not on an inventory yet"}</b>
      <p className="ih-t14">
        {data.across
          ? data.across.stores < n ? "A store that has not entered it, or has a box with no size, is not added in." : "Every store's own latest inventory, added up."
          : "Pick a store in the store bar for days left, what went missing and its line on To order."}
      </p>
    </Rise>
  )
}
