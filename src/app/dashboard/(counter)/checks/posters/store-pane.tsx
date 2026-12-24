"use client"

import { useEffect, useRef, useState } from "react"
import { useOnPhone } from "@/components/counter/shell/use-surface"
import { Button, type ActState } from "@/components/counter/ui"
import { rotateCheckLink } from "@/lib/counter/actions/checks"
import { shortStoreName } from "@/lib/checks/names"
import { Icon } from "../kit"
import { LinksIcon, PaneHead, type LinksSave } from "./links-bits"
import { Poster, type PosterStore } from "./poster"

/** One store: its poster, the link behind it, and the ways to hand it out. */
export function StorePane({
  store,
  renewed,
  printing,
  save,
  rotating,
  onPrint,
  onRenewed,
  onStep,
  onTrouble,
}: {
  store: PosterStore
  /** A new link was made just now, so the printed poster is out of date. */
  renewed: boolean
  printing: boolean
  save: LinksSave
  rotating: ActState
  onPrint: () => void
  onRenewed: () => void
  /** The store before or after. Left out on a phone and when there is only one. */
  onStep?: (by: 1 | -1) => void
  onTrouble: (text: string) => void
}) {
  const phone = useOnPhone()
  const name = shortStoreName(store.name)
  const [asking, setAsking] = useState(false)
  const [copied, setCopied] = useState(false)
  const warning = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!copied) return
    const t = setTimeout(() => setCopied(false), 2000)
    return () => clearTimeout(t)
  }, [copied])
  useEffect(() => {
    if (asking) warning.current?.scrollIntoView?.({ block: "nearest" })
  }, [asking])

  const message = `${name} store checks. Open this, enter your PIN, and tick your tasks: ${store.link}`
  const copy = () =>
    navigator.clipboard.writeText(store.link).then(
      () => setCopied(true),
      () => onTrouble("Couldn’t copy. Press and hold the link to select it instead."),
    )
  const share = () => {
    // A browser with no share menu gets the link copied instead. Closing the menu is not a failure.
    if (typeof navigator.share !== "function") return copy()
    return navigator.share({ title: `${name} store checks`, text: message }).catch(() => {})
  }

  return (
    <>
      <PaneHead title={name} sub="Poster and link for the crew">
        {onStep && (
          <span className="ckl-step">
            <button type="button" aria-label="Store before" onClick={() => onStep(-1)}>
              <Icon name="left" />
            </button>
            <button type="button" aria-label="Next store" onClick={() => onStep(1)}>
              <Icon name="right" />
            </button>
          </span>
        )}
      </PaneHead>
      <div className="ckk-scroll ckk-swap ckl-store">
        <div className={`ckl-sheet${printing ? " is-going" : ""}`}>
          {/* The key redraws the poster with a small pop when its link changes. */}
          <div key={store.link} className={renewed ? "ckl-fresh" : undefined}>
            <Poster store={store} />
          </div>
        </div>
        <div className="ckl-do">
          {renewed && !asking && (
            <div className="ckl-ask is-good ckk-in" role="status">
              <b>New link is ready</b>
              <p>The old poster no longer works. Print this one and swap it on the wall.</p>
            </div>
          )}
          <Button variant="primary" onClick={onPrint}>
            <LinksIcon name="print" />
            Print poster
          </Button>
          <div className="ckl-url">
            <small>Link for {name}</small>
            <b>{store.link.replace(/^https?:\/\//, "")}</b>
          </div>
          <Button className={`ckl-copy${copied ? " is-copied" : ""}`} onClick={copy}>
            <span>
              <LinksIcon name="copy" />
              Copy link
            </span>
            <span aria-hidden={!copied} role="status">
              <Icon name="ok" />
              Copied
            </span>
          </Button>
          {/* Opens Messages with the words filled in; the owner picks who gets it. */}
          <a className="cu-btn cu-btn--plain" href={`sms:?&body=${encodeURIComponent(message)}`}>
            <Icon name="msg" />
            Text to crew
          </a>
          {phone && (
            <Button onClick={share}>
              <LinksIcon name="up" />
              Share
            </Button>
          )}
          {asking ? (
            <div className="ckl-ask ckk-in" ref={warning} role="group" aria-label="Make a new link">
              <b>Stop the old {name} poster?</b>
              <p>
                Every {name} poster already on a wall stops working, and so does the old link. Do this if someone outside the store has it.
              </p>
              <Button
                variant="primary"
                state={rotating}
                onClick={() =>
                  save("rotate", () => rotateCheckLink({ storeId: store.id }), {
                    onDone: () => {
                      setAsking(false)
                      onRenewed()
                    },
                  })
                }
              >
                Yes, make a new link
              </Button>
              <Button disabled={rotating === "busy"} onClick={() => setAsking(false)}>
                Keep this one
              </Button>
            </div>
          ) : (
            <Button variant="quiet" className="ckl-quiet ckk-in" onClick={() => setAsking(true)}>
              Make a new link
            </Button>
          )}
        </div>
      </div>
    </>
  )
}

/** Every store's poster together, to print in one go. */
export function AllPosters({ stores, printing, onPrint, onPick }: { stores: PosterStore[]; printing: boolean; onPrint: () => void; onPick: (id: string) => void }) {
  return (
    <>
      <PaneHead title={stores.length > 1 ? `All ${stores.length} posters` : "Poster"} sub="Letter size, one page each">
        <Button variant="primary" onClick={onPrint}>
          <LinksIcon name="print" />
          Print
        </Button>
      </PaneHead>
      <div className="ckk-scroll ckk-swap">
        <div className={`ckl-three${printing ? " is-going" : ""}`}>
          {stores.map((s) => (
            <button key={s.id} type="button" className="ckl-sheet" aria-label={`Open the ${shortStoreName(s.name)} poster`} onClick={() => onPick(s.id)}>
              <Poster store={s} />
            </button>
          ))}
        </div>
        <p className="ckl-hint">If the red band prints white, turn on “Background graphics” in the print window.</p>
      </div>
    </>
  )
}
