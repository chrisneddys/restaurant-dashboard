"use client"

import "@/styles/counter-inv-live.css"
import { useCallback, useEffect, useState } from "react"
import { useRouter } from "next/navigation"
import { LoadingBlock } from "@/components/counter"
import type { Loaded } from "@/lib/counter/actions/inventory-plain"
import { openLive } from "@/lib/counter/actions/this-week"
import type { PlainStore } from "@/lib/counter/adapters/inventory-plain"
import { INVENTORY_WALK_HREF } from "@/lib/counter/nav"
import { agoWords, type LiveView } from "@/lib/counter/this-week"
import { clock } from "@/lib/counter/when"
import { useInv } from "../inventory-ui"
import { Photo } from "../photo"
import { Acts, Btn, BtnLink, Empty, Fact, ListHead, Middle, Ring } from "./bits"
import { CrewLinkBtn } from "./crew-link"

const FAILED = "This did not load. Try again."
/** While it is being entered and on screen, how often it is read again by itself. */
const AGAIN_MS = 60_000

type LiveStore = PlainStore & { crewLink?: string | null }

const ask = (storeId: string, week: string) => openLive({ storeId, week }).catch((): Loaded<LiveView> => ({ ok: false, error: FAILED }))

/** A store's inventory while it can still be sent in: how far along each place is and what was just entered, or not started. */
export function LiveInventory({ store, week }: { store: LiveStore; week: string }) {
  return <Live key={`${store.id}/${week}`} store={store} week={week} />
}

function Live({ store, week }: { store: LiveStore; week: string }) {
  const [got, setGot] = useState<Loaded<LiveView> | null>(null)
  const [asking, setAsking] = useState(false)
  const router = useRouter()
  const to = useInv()
  // A figure on screen is not taken away because the next read failed.
  const keep = useCallback((r: Loaded<LiveView>) => setGot((was) => (!r.ok && was?.ok ? was : r)), [])
  const read = useCallback(() => ask(store.id, week).then(keep), [store.id, week, keep])
  useEffect(() => {
    let here = true
    void ask(store.id, week).then((r) => { if (here) keep(r) })
    return () => { here = false }
  }, [store.id, week, keep])
  const state = got?.ok ? got.data.state : null
  useEffect(() => {
    if (state !== "open") return
    const id = window.setInterval(() => {
      if (document.visibilityState === "visible") void read()
    }, AGAIN_MS)
    return () => window.clearInterval(id)
  }, [state, read])
  // Sent in since the page was drawn: the page's own figures have it.
  useEffect(() => {
    if (state === "in") router.refresh()
  }, [state, router])

  const again = async () => {
    setAsking(true)
    await read()
    setAsking(false)
  }
  if (!got) return <LoadingBlock />
  if (!got.ok) {
    return <div role="alert"><Empty>{got.error}</Empty><Acts middle><Btn disabled={asking} onClick={() => void again()}>Try again</Btn></Acts></div>
  }
  const d = got.data
  const count = (label: string, finish = false) => <BtnLink href={to(INVENTORY_WALK_HREF, { store: store.id, finish: finish ? "1" : null })}>{label}</BtnLink>
  if (d.state === "in") return <Middle icon="tick" tone="good"><p role="status"><b>{store.name} just sent it in.</b><br />Adding it up now.</p></Middle>
  if (d.state === "none") {
    return (
      <Middle icon="list">
        <p><b>{store.name} has not started.</b><br />The crew can count from their checks page until {d.until} at 4 am.</p>
        <Acts middle><CrewLinkBtn go store={store} />{count("Count it myself")}</Acts>
      </Middle>
    )
  }
  const all = d.total > 0 && d.done >= d.total
  return (
    <>
      <div className="invl-p">
        {d.places.map((p) => (
          <div key={p.id}>
            <Ring done={p.done} of={p.of} size={54} />
            <span>{p.label}<small>{p.done >= p.of ? "Done" : p.done > 0 ? `${p.of - p.done} left` : "Not started"}</small></span>
          </div>
        ))}
      </div>
      <ListHead aside={[d.by, d.startedAt ? `started ${clock(new Date(d.startedAt))}` : null].filter(Boolean).join(", ")}>Just counted</ListHead>
      {d.recent.length === 0 ? <Empty>Nothing entered yet.</Empty> : null}
      {d.recent.map((r, i) => (
        <Fact key={r.id} d={i} lead={<Photo rawName={r.rawName} name={r.name} ingredientId={r.id} hasPhoto={r.hasPhoto} lg />} title={r.name} sub={agoWords(r.at, d.now) ?? clock(new Date(r.at))} end={r.typed} />
      ))}
      <Acts>
        <Btn icon="clock" disabled={asking} aria-busy={asking || undefined} onClick={() => void again()}>Get the latest</Btn>
        {count(all ? "Check it and send it in" : "Finish it myself", all)}
      </Acts>
    </>
  )
}
