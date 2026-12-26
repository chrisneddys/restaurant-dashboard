"use client"

import { useRef, useState, type ReactNode, type RefObject } from "react"
import dynamic from "next/dynamic"
import { useRouter, useSearchParams } from "next/navigation"
import "@/styles/crew-inventory.css"
import "@/styles/owner-count.css"
import { useSurfaceHref } from "@/components/counter"
import { IntentLink as Link } from "@/components/counter/shell/intent-link"
import { COUNT_TEXT, sayDay, type Lang } from "@/components/count-flow/text"
import { Tabs } from "@/components/counter/ui/tabs"
import type { Progress } from "@/app/checks/[code]/inventory/crew-count"
import { shortStoreName } from "@/lib/checks/names"
import { INVENTORY_BACK } from "@/lib/counter/nav"
import type { WalkData } from "@/lib/counter/adapters/count"
import type { Place } from "@/lib/inventory/places"
import { ownerApi, viewOf } from "./owner-api"
import { StorePick } from "./store-pick"

/** The crew's own screens, fetched once the store is known. Never drawn on the server: what is still unsent is on this device. */
const CrewCount = dynamic(() => import("@/app/checks/[code]/inventory/crew-count").then((m) => m.CrewCount), { ssr: false })

/**
 * The owner taking inventory, on the same screens as the crew and with no
 * PIN: which store first, then those screens with the owner's server actions
 * behind them (`ownerApi`). A card beside the places on a computer, the whole
 * screen on a phone.
 */
export function OwnerCount({ data, base }: { data: WalkData; base: "/dashboard/count" | "/m/count" }) {
  const [api] = useState(() => ownerApi(data))
  const [initial] = useState(() => viewOf(data))
  const [lang, setLang] = useState<Lang>("en")
  const [now, setNow] = useState<Progress | null>(null)
  const place = useRef<((p: Place) => void) | null>(null)
  const router = useRouter()
  const href = useSurfaceHref()
  // "Finish it" on Inventory's This week opens an entered inventory at its last step.
  const finish = useSearchParams().get("finish") === "1"
  if (!data.picked) return <StorePick cards={data.storeCards} base={base} />

  const storeId = data.store.id
  const name = shortStoreName(data.store.name)
  const home = href(`${INVENTORY_BACK.href}?${new URLSearchParams({ store: storeId })}`)
  const t = COUNT_TEXT[lang]
  const screens = (leave?: { label: string; go: () => void }) => (
    <CrewCount
      code={`owner.${storeId}`}
      storeName={name}
      lang={lang}
      t={t}
      firstName=""
      initial={initial}
      api={api}
      start={finish ? "review" : "list"}
      onLang={setLang}
      onSignedOut={() => router.refresh()}
      after={{
        line: t.doneOwner,
        links: (
          <>
            <Link className="cki-big" href={href(`/dashboard/count/order?${new URLSearchParams({ store: storeId })}`)}>{t.toOrder}</Link>
            <Link className="cki-big q" href={href(`/dashboard/count?${new URLSearchParams({ store: storeId })}`)}>{t.addsUp}</Link>
          </>
        ),
      }}
      whenEmpty={<Link className="cki-big" href={href("/dashboard/count/setup")}>{t.setUp}</Link>}
      onProgress={setNow}
      placeRef={place}
      {...(leave ? { leave } : {})}
    />
  )

  if (base === "/m/count") {
    const change = data.stores.length > 1
    return (
      <div className="cki oc-full" lang={lang}>
        {screens({ label: change ? t.stores : t.title, go: () => router.push(change ? `${base}/walk` : home) })}
      </div>
    )
  }
  return (
    <Desk data={data} now={now} place={place} home={home}>
      <div className="cki oc-card" lang={lang}>{screens()}</div>
    </Desk>
  )
}

/** Round the card on a computer: how far along it is, which store, each place, which week. */
function Desk({ data, now, place, home, children }: { data: WalkData; now: Progress | null; place: RefObject<((p: Place) => void) | null>; home: string; children: ReactNode }) {
  const places = now?.places ?? []
  const done = places.reduce((n, p) => n + p.done, 0)
  return (
    <div className="oc">
      <div className="oc-top">
        <p className="oc-n"><b>{done}</b> of {data.items.length}</p>
        <p className="oc-say">done at {shortStoreName(data.store.name)}. <b>These are the same screens the crew use.</b> Type numbers and press Enter to move on.</p>
        <Link className="oc-leave" href={home}>Leave, it&rsquo;s saved</Link>
      </div>
      <div className="oc-g">
        <div>
          {data.stores.length > 1 && (
            <>
              <h3>Which store?</h3>
              <Tabs label="Store" active={data.store.id} items={data.stores.map((s) => ({ key: s.id, label: shortStoreName(s.name), href: `/dashboard/count/walk?${new URLSearchParams({ store: s.id })}` }))} />
            </>
          )}
          <ul className="oc-places">
            {places.map((p) => (
              <li key={p.id}>
                <button type="button" onClick={() => place.current?.(p.id)}>
                  <svg viewBox="0 0 42 42" aria-hidden="true">
                    <circle cx="21" cy="21" r="18" />
                    {p.done > 0 && <circle className="v" cx="21" cy="21" r="18" pathLength={100} strokeDasharray="100 100" strokeDashoffset={100 - (100 * p.done) / p.total} />}
                    <text x="21" y="26" textAnchor="middle">{p.done}</text>
                  </svg>
                  <span><b>{p.label}</b><small>{p.done === p.total ? "Done" : p.done ? `${p.total - p.done} left` : `Not started, ${p.total} ${p.total === 1 ? "item" : "items"}`}</small></span>
                  <svg className="go" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5l7 7-7 7" /></svg>
                </button>
              </li>
            ))}
          </ul>
          {now?.endDay && (
            <>
              <h3>Which week?<span>{sayDay(COUNT_TEXT.en, now.endDay, now.endDay)}</span></h3>
              <p>This inventory is for the week ending Sunday. Until Wednesday at 4 am, a late one still goes to last week.</p>
            </>
          )}
        </div>
        {children}
      </div>
    </div>
  )
}
