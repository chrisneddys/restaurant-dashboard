"use client"

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react"
import { ModalDialog } from "@/components/counter/modal-dialog"
import { Tabs } from "@/components/counter/ui"
import { Icon } from "./icons"
import { slideIn } from "./view"

/**
 * Inventory's page shape, the same as Store checks Today (`.cks`): one big
 * figure and a sentence, a control at the right, then a list beside a card
 * that fits the window. `single` (a phone): the list is the page and the card
 * opens over it, full screen, with Back.
 */
export function Board({
  single, big, say, control, bar, list, card, cardLabel, open = false, onBack, layout,
}: {
  single: boolean
  /** The page's one figure. Left out while there is none to give. */
  big?: ReactNode
  say: ReactNode
  /** At the right of the sentence: the week strip, a search. */
  control?: ReactNode
  /** A row under it: tabs, the store switch. */
  bar?: ReactNode
  list: ReactNode
  card: ReactNode
  /** Names the opened card for a screen reader. */
  cardLabel: string
  /** On a phone, whether the card is open. */
  open?: boolean
  onBack: () => void
  /** `wide`: a narrow list and a wide card. */
  layout?: "wide" | "even"
}) {
  return (
    <div className="cks inv" data-single={single || undefined} data-bar={bar ? "" : undefined}>
      <div className="inv-tops">
        <div className="cks-top">
          <div className="inv-lead">
            {big === undefined || big === null ? null : <b className="inv-big">{big}</b>}
            <p className="cks-lead">{say}</p>
          </div>
          {control}
        </div>
        {bar ? <div className="inv-bar">{bar}</div> : null}
      </div>
      <div className="cks-two" data-layout={layout}>
        <div className="cks-list">{list}</div>
        {single ? null : <div className="cks-card">{card}</div>}
      </div>
      {single ? <Over open={open} label={cardLabel} onBack={onBack}>{card}</Over> : null}
    </div>
  )
}

/** How long a closed card takes to slide away; a little over `--ct-dur-rise`. */
const LEAVE_MS = 240

/** The card over the whole phone. Slides in, and away again when it closes. */
function Over({ open, label, onBack, children }: { open: boolean; label: string; onBack: () => void; children: ReactNode }) {
  const [shown, setShown] = useState(open)
  const [last, setLast] = useState<ReactNode>(children)
  if (open && !shown) setShown(true)
  if (open && last !== children) setLast(children)
  const leaving = shown && !open
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!leaving) return
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches
    const id = window.setTimeout(() => setShown(false), still ? 0 : LEAVE_MS)
    return () => window.clearTimeout(id)
  }, [leaving])
  // iOS lays the keyboard over the page: keep the card in the part still seen.
  useEffect(() => {
    const vv = window.visualViewport
    if (!shown || !vv) return
    const fit = () => {
      const el = box.current
      if (!el || vv.scale > 1.01) return
      el.style.setProperty("--cks-h", `${Math.round(vv.height)}px`)
      el.style.setProperty("--cks-y", `${Math.round(vv.offsetTop)}px`)
    }
    fit()
    vv.addEventListener("resize", fit)
    vv.addEventListener("scroll", fit)
    return () => {
      vv.removeEventListener("resize", fit)
      vv.removeEventListener("scroll", fit)
    }
  }, [shown])
  if (!shown) return null
  return (
    <ModalDialog className="cks-view inv-view" aria-label={label} onClose={onBack}>
      <div className="cks-view__in" data-leaving={leaving || undefined} ref={box}>{open ? children : last}</div>
    </ModalDialog>
  )
}

export type CardTab = { key: string; label: string; badge?: ReactNode }

/**
 * The card: a head (what it is, a line under it, a figure at the right), its
 * tabs, the body that scrolls and an optional foot that stays. `at` names what
 * the body shows; when it changes the body comes in from `from` (-1 left, 1
 * right, 0 up), so stepping forward and back reads as such.
 */
export function CardView({
  title, sub, lead, end, tabs, tab, onTab, foot, onBack, at, from = 0, children,
}: {
  title: ReactNode
  sub?: ReactNode
  lead?: ReactNode
  end?: ReactNode
  tabs?: CardTab[]
  tab?: string
  onTab?: (key: string) => void
  foot?: ReactNode
  /** Draws Back in place of `lead`: the phone's way out, or a step back inside the card. */
  onBack?: () => void
  at: string
  from?: -1 | 0 | 1
  children: ReactNode
}) {
  const pane = useRef<HTMLDivElement>(null)
  const was = useRef({ at, tab })
  useLayoutEffect(() => {
    const w = was.current
    if (w.at === at && w.tab === tab) return
    was.current = { at, tab }
    const i = tabs?.findIndex((t) => t.key === tab) ?? 0
    const j = tabs?.findIndex((t) => t.key === w.tab) ?? 0
    const way = w.at === at ? Math.sign(i - j) : from
    if (pane.current) pane.current.scrollTop = 0
    slideIn(pane.current, way * 22, way === 0 ? 8 : 0)
  }, [at, tab, tabs, from])
  return (
    <>
      <header className="cks-head">
        {onBack ? (
          <button type="button" className="cks-back" onClick={onBack}>
            <Icon name="back" />
            Back
          </button>
        ) : lead}
        <div className="cks-head__t">
          <h3>{title}</h3>
          {sub ? <p>{sub}</p> : null}
        </div>
        {end ? <div className="inv-end">{end}</div> : null}
      </header>
      {tabs && tabs.length > 1 && tab && onTab ? <Tabs label="Part" active={tab} onSelect={onTab} items={tabs} /> : null}
      <div className="inv-pane" ref={pane}>{children}</div>
      {foot ? <footer className="inv-foot">{foot}</footer> : null}
    </>
  )
}

/** The page's shape while its figures load, so nothing jumps when they land. */
export function BoardSkeleton({ phone = false, bar = false, layout, rows = 5 }: { phone?: boolean; bar?: boolean; layout?: "wide" | "even"; rows?: number }) {
  const bone = (width: number | string, height: number, r?: number) => <span className="cks-bone" style={{ width, height, maxWidth: "100%", ...(r ? { borderRadius: r } : {}) }} />
  return (
    <div className="cks inv" data-single={phone || undefined} data-bar={bar ? "" : undefined}>
      <span className="sr-only" role="status">Loading</span>
      <div className="inv-tops" aria-hidden>
        <div className="cks-top">
          <div className="inv-lead">{bone(150, 52)}{bone("min(34ch, 70%)", 24)}</div>
        </div>
        {bar ? <div className="inv-bar">{bone(phone ? "100%" : 330, 52, 26)}</div> : null}
      </div>
      <div className="cks-two" data-layout={layout} aria-hidden>
        <div className="cks-list">
          {Array.from({ length: rows }, (_, i) => (
            <div key={i} className="inv-r"><span className="cks-bone cks-bone--disc" />{bone("62%", 20)}</div>
          ))}
        </div>
        {phone ? null : (
          <div className="cks-card">
            <div className="cks-head"><span className="cks-bone cks-bone--disc" />{bone(180, 20)}</div>
            <div className="inv-pane">{bone("100%", 68, 16)}{[0, 1, 2, 3].map((i) => <div key={i} className="inv-i">{bone(48, 48, 14)}{bone("55%", 20)}</div>)}</div>
          </div>
        )}
      </div>
    </div>
  )
}
