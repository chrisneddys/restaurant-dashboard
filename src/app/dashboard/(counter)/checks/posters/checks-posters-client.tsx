"use client"

import "@/styles/counter-checks-links.css"

import localFont from "next/font/local"
import { useEffect, useOptimistic, useRef, useState } from "react"
import { createPortal } from "react-dom"
import { Section, usePageChrome } from "@/components/counter"
import { useUrlParam } from "@/components/counter/keep/use-url-param"
import { useOnPhone } from "@/components/counter/shell/use-surface"
import { Answer, Button, useAct } from "@/components/counter/ui"
import type { LinksData, LinksSections } from "@/lib/counter/adapters/checks-links"
import type { SectionSources } from "@/lib/counter/adapters/types"
import { shortStoreName } from "@/lib/checks/names"
import { ChecksHead } from "../checks-head"
import { Icon, PickRow, Split, useSay } from "../kit"
import { EmailPane } from "./email-pane"
import { LinksIcon, type LinksSave } from "./links-bits"
import { LinksSkeleton } from "./links-skeleton"
import { keptWords, PhotoPane } from "./photo-pane"
import { Poster, type PosterStore } from "./poster"
import { AllPosters, StorePane } from "./store-pane"

/**
 * The poster wears the restaurant's display face, as the crew page does
 * (src/app/checks/layout.tsx). Not preloaded: only this page and /checks use
 * it (see the next/font rule in scripts/counter-lint.ts).
 */
const bowlby = localFont({
  src: "../../../../../fonts/bowlby-one-latin.woff2",
  variable: "--font-bowlby",
  display: "swap",
  preload: false,
})

/**
 * Store checks, Links & email. A row per store with its poster, then who gets
 * the check emails and how long photos stay; the picked one opens beside the
 * list. The posters are US Letter sheets; the QR carries the logo in its
 * middle (error correction H, logo held to half the width: past about 60% it
 * stops reading).
 */
export function ChecksPostersClient({ sections }: { sections: SectionSources<LinksSections> }) {
  usePageChrome({ leaf: "Links & email" })
  return (
    <>
      <ChecksHead sub="" />
      <Section bare keep title="Links & email" data={sections.links} placeholder={<LinksSkeleton />}>
        {(d) => <Links data={d} />}
      </Section>
    </>
  )
}

type Settings = { emails: string[]; keepDays: number | null }

function Links({ data }: { data: LinksData }) {
  const phone = useOnPhone()
  const { stores } = data
  const [asked, setAsked] = useUrlParam("show")
  // The stores being printed right now: one, or every store at once.
  const [printing, setPrinting] = useState<string[] | null>(null)
  /** Stores given a new link since the page opened: their printed posters are out of date. */
  const [renewed, setRenewed] = useState<string[]>([])
  const [now, change] = useOptimistic<Settings, Partial<Settings>>({ emails: data.reportEmails, keepDays: data.photoKeepDays }, (s, x) => ({ ...s, ...x }))
  const { act, stateOf } = useAct()
  const { say, fail, bar } = useSay()

  const known = asked === "all" || asked === "emails" || asked === "photos" || stores.some((s) => s.id === asked)
  const at = known ? asked : phone ? "" : stores[0].id
  const store = stores.find((s) => s.id === at)
  const open = phone && at !== ""

  const save: LinksSave = (key, work, o = {}) =>
    act(key, work, {
      optimistic: o.optimistic,
      onDone: () => {
        o.onDone?.()
        if (o.said) say(o.said, o.undo)
      },
      onFailed: (error) => fail(error === "network" ? "That didn’t save. Check your connection and try again." : error),
    })
  const step = (by: 1 | -1) => setAsked(stores[(stores.findIndex((s) => s.id === at) + by + stores.length) % stores.length].id)
  const current = (id: string) => !phone && at === id
  const getters = now.emails.length

  return (
    <div className={`ckl ${bowlby.variable}`}>
      <div className="ckl-top">
        <Answer>
          <b>Crew scan the poster or open the link, then type their PIN.</b> Each store has its own.
        </Answer>
        <Button aria-pressed={current("all")} onClick={() => setAsked("all")}>
          <LinksIcon name="print" />
          {stores.length > 1 ? `Print all ${stores.length} posters` : "Print the poster"}
        </Button>
      </div>
      <Split
        narrow
        open={open}
        title="Links & email"
        onClose={() => setAsked("")}
        list={
          <>
            <h3 className="ckk-h">Posters and links</h3>
            {stores.map((s, i) => (
              <PickRow
                key={s.id}
                index={i}
                lead={
                  <span className="ckl-thumb" aria-hidden>
                    <Poster store={s} />
                  </span>
                }
                title={shortStoreName(s.name)}
                sub={renewed.includes(s.id) ? <span className="ckk-good">New link. Print it again</span> : "Poster and link"}
                current={current(s.id)}
                onClick={() => setAsked(s.id)}
              />
            ))}
            <h3 className="ckk-h">For every store</h3>
            <PickRow
              index={stores.length}
              lead={
                <span className="ckl-lead">
                  <Icon name="mail" size={22} />
                </span>
              }
              title="Check emails"
              sub={
                getters === 0 ? (
                  <span className="ckk-bad">Nobody gets them</span>
                ) : !data.emailReady ? (
                  <span className="ckk-warn">Email is not switched on yet</span>
                ) : (
                  `${getters} ${getters === 1 ? "person gets" : "people get"} them`
                )
              }
              current={current("emails")}
              onClick={() => setAsked("emails")}
            />
            <PickRow
              index={stores.length + 1}
              lead={
                <span className="ckl-lead">
                  <Icon name="cam" size={22} />
                </span>
              }
              title="Photo storage"
              sub={keptWords(now.keepDays)}
              current={current("photos")}
              onClick={() => setAsked("photos")}
            />
          </>
        }
      >
        {store ? (
          <StorePane
            key={store.id}
            store={store}
            renewed={renewed.includes(store.id)}
            printing={printing?.includes(store.id) ?? false}
            save={save}
            rotating={stateOf("rotate")}
            onPrint={() => setPrinting([store.id])}
            onRenewed={() => setRenewed((r) => [...r, store.id])}
            onStep={phone || stores.length < 2 ? undefined : step}
            onTrouble={fail}
          />
        ) : at === "all" ? (
          <AllPosters stores={stores} printing={printing !== null} onPrint={() => setPrinting(stores.map((s) => s.id))} onPick={setAsked} />
        ) : at === "emails" ? (
          <EmailPane emails={now.emails} ready={data.emailReady} example={data.example} save={save} show={(emails) => change({ emails })} />
        ) : at === "photos" ? (
          <PhotoPane days={now.keepDays} today={data.today} save={save} saving={stateOf("photos")} show={(keepDays) => change({ keepDays })} />
        ) : null}
        {/* On a phone the open pane covers the page, so the bar has to be inside it. */}
        {open && bar}
      </Split>
      {!open && bar}
      {printing && <PrintSheets stores={stores.filter((s) => printing.includes(s.id))} onDone={() => setPrinting(null)} />}
    </div>
  )
}

/**
 * The sheets to print, put straight under <body> so print CSS can hide the
 * rest of the page by display (one sheet per page, page breaks between),
 * rather than pinning one poster over a hidden page, which can't paginate.
 */
function PrintSheets({ stores, onDone }: { stores: PosterStore[]; onDone: () => void }) {
  // Held in a ref so a parent re-render doesn't reopen the print dialog.
  const doneRef = useRef(onDone)
  useEffect(() => {
    doneRef.current = onDone
  })
  useEffect(() => {
    // Runs after the sheets are in the document, so the dialog sees them.
    const done = () => doneRef.current()
    window.addEventListener("afterprint", done, { once: true })
    // Let the logo and font load before the dialog snapshots the page.
    const t = window.setTimeout(() => window.print(), 150)
    return () => {
      window.clearTimeout(t)
      window.removeEventListener("afterprint", done)
    }
  }, [])
  return createPortal(
    <div className={`ck-printsheets ${bowlby.variable}`}>
      {stores.map((s) => (
        <Poster key={s.id} store={s} />
      ))}
    </div>,
    document.body,
  )
}
