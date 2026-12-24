"use client"

import { useSurfaceHref } from "@/components/counter"
import { ModalDialog } from "@/components/counter/modal-dialog"
import { IntentLink } from "@/components/counter/shell/intent-link"
import { shortStoreName } from "@/lib/checks/names"
import type { TodayData } from "@/lib/counter/adapters/checks"
import { Glyph } from "../checks-ui"
import { ClosedDayOffers, ClosedDaysAhead } from "../closed-days-ui"
import { Icon } from "./icons"
import type { NoticeKey } from "./store-tools"

/** What a notice at the top of Today opens. Loaded on its own: most visits never open one. */
export function NoticeDialog({ data, open, onClose }: { data: TodayData; open: NoticeKey; onClose: () => void }) {
  const title = open === "missed" ? "Missed checks" : "Closed days"
  return (
    <ModalDialog className="cks-dialog" aria-label={title} onClose={onClose} onClick={onClose}>
      <div className="cks-dialog__in" onClick={(e) => e.stopPropagation()}>
        <header>
          <h2>{title}</h2>
          <button type="button" className="cks-ic" aria-label="Close" onClick={onClose}>
            <Icon name="cross" />
          </button>
        </header>
        {open === "missed" ? (
          <Missed data={data} />
        ) : (
          <>
            <ClosedDayOffers days={data.closedDays} />
            <ClosedDaysAhead days={data.closedDays} />
          </>
        )}
      </div>
    </ModalDialog>
  )
}

function Missed({ data }: { data: TodayData }) {
  const href = useSurfaceHref()
  const m = data.missed
  if (!m) return <p className="ck-meta">Nothing was missed since yesterday.</p>
  const heads = m.stores[0]?.cells ?? []
  return (
    <>
      <p>{m.line}</p>
      <div className="ck-sumgrid" style={{ gridTemplateColumns: `minmax(0,1.3fr) repeat(${heads.length}, minmax(0,1fr))` }}>
        <span />
        {heads.map((c) => (
          <span key={`${c.day}-${c.kind}`} className="ck-mono cks-mid">
            {c.label}
          </span>
        ))}
        {m.stores.flatMap((s) => [
          <span key={s.id}>{shortStoreName(s.name)}</span>,
          ...s.cells.map((c) => (
            <span key={`${s.id}-${c.day}-${c.kind}`} className="cks-mid">
              <Glyph status={c.status} small title={`${shortStoreName(s.name)} · ${c.label}`} />
            </span>
          )),
        ])}
      </div>
      <IntentLink className="btn cks-start" href={href("/dashboard/checks/history")}>
        Open History
      </IntentLink>
    </>
  )
}
