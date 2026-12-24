"use client"

import { useState } from "react"
import { useSurfaceHref } from "@/components/counter"
import { ModalDialog } from "@/components/counter/modal-dialog"
import { IntentLink } from "@/components/counter/shell/intent-link"
import { actMarks, useAct } from "@/components/counter/ui"
import { shortStoreName } from "@/lib/checks/names"
import { setChecksPaused, setStoreClosed } from "@/lib/counter/actions/checks"
import type { TodayData } from "@/lib/counter/adapters/checks"
import { checkDayHref } from "@/lib/counter/links"
import { Glyph, OutcomeLine, type Outcome } from "../checks-ui"
import { ClosedDayOffers, ClosedDaysAhead } from "../closed-days-ui"
import { Icon } from "./icons"
import { MenuWords, RoundMenu } from "./menu"
import type { Picked } from "./view"

/**
 * What an owner does about a store rather than about one check: close it for
 * the day or days ahead, pause its checks for training, go to its list. In the
 * check's "…" menu and in one dialog, so none of it sits above the checks.
 */

export function StoreMenu({ picked, today, onDays }: { picked: Picked; today: string; onDays: () => void }) {
  const href = useSurfaceHref()
  const { act, stateOf, busy } = useAct()
  const [outcome, setOutcome] = useState<Outcome>(null)
  const { store, name } = picked
  const run = (key: string, work: () => Promise<{ ok: true } | { ok: false; error: string }>, close: () => void) =>
    act(
      key,
      async () => {
        const r = await work()
        setOutcome(r.ok ? null : { ok: false, text: r.error })
        return r
      },
      { onDone: close },
    )
  return (
    <RoundMenu icon="more" label={`More for ${name}`}>
      {(close) => (
        <>
          <button
            {...actMarks(stateOf("closed"))}
            type="button"
            role="menuitem"
            tabIndex={-1}
            disabled={busy}
            onClick={() => run("closed", () => setStoreClosed({ storeId: store.id, day: today, closed: !store.closedToday }), close)}
          >
            <MenuWords sub={store.closedToday ? "It is marked closed today" : "Today’s checks won’t count as missed"}>
              {store.closedToday ? `Open ${name} again` : `Mark ${name} closed today`}
            </MenuWords>
          </button>
          <button
            type="button"
            role="menuitem"
            tabIndex={-1}
            onClick={() => {
              close()
              onDays()
            }}
          >
            <MenuWords sub="A holiday, or a day off coming up">Set closed days ahead</MenuWords>
          </button>
          <button
            {...actMarks(stateOf("pause"))}
            type="button"
            role="menuitem"
            tabIndex={-1}
            disabled={busy}
            onClick={() => run("pause", () => setChecksPaused({ storeId: store.id, paused: !store.paused }), close)}
          >
            <MenuWords sub={store.paused ? `${store.paused}. The crew page is practice only` : "Nothing counts as missed or late"}>
              {store.paused ? "Resume checks" : "Pause for training"}
            </MenuWords>
          </button>
          <IntentLink role="menuitem" tabIndex={-1} href={href(`/dashboard/checks/checklists?store=${store.id}`)}>
            <MenuWords>Edit this checklist</MenuWords>
          </IntentLink>
          <IntentLink role="menuitem" tabIndex={-1} href={href(checkDayHref({ storeId: store.id, day: picked.day, kind: picked.kind }))}>
            <MenuWords>See it in History</MenuWords>
          </IntentLink>
          <OutcomeLine outcome={outcome} />
        </>
      )}
    </RoundMenu>
  )
}

/** The store's checks are paused for training: said on its check, with the way back. */
export function PausedNote({ storeId, since }: { storeId: string; since: string }) {
  const href = useSurfaceHref()
  const { act, stateOf, busy } = useAct()
  const [outcome, setOutcome] = useState<Outcome>(null)
  return (
    <div className="ck-pause" role="status">
      <b>Paused for training</b>
      <span className="ck-meta">
        {since}. Nothing counts as missed or late, nothing goes to Needs you, and the crew page is practice only.
      </span>
      <span className="ck-row">
        <button
          {...actMarks(stateOf("go"))}
          type="button"
          className="btn"
          disabled={busy}
          onClick={() =>
            act("go", async () => {
              const r = await setChecksPaused({ storeId, paused: false })
              setOutcome(r.ok ? null : { ok: false, text: r.error })
              return r
            })
          }
        >
          Resume checks
        </button>
        <IntentLink className="ck-link" href={href(`/dashboard/stores/${storeId}`)}>
          Store settings
        </IntentLink>
        <OutcomeLine outcome={outcome} />
      </span>
    </div>
  )
}

export type NoticeKey = "missed" | "days"

/** The things to know that are not today's checks, a few words each; the rest opens in a dialog. */
export function Notices({ data, onOpen }: { data: TodayData; onOpen: (n: NoticeKey) => void }) {
  const { offers, set } = data.closedDays
  const m = data.missed
  if (!m && offers.length === 0 && set.length === 0) return null
  return (
    <div className="cks-notes">
      {m && (
        <button type="button" data-tone="bad" onClick={() => onOpen("missed")}>
          {m.count} missed since yesterday
        </button>
      )}
      {offers.length > 0 && (
        <button type="button" onClick={() => onOpen("days")}>
          Closed {offers.length > 2 ? `${offers.length} days soon` : offers.map((o) => o.label).join(" and ")}?
        </button>
      )}
      {set.length > 0 && (
        <button type="button" onClick={() => onOpen("days")}>
          Closed {set.length > 2 ? `${set.length} days ahead` : set.map((s) => s.label).join(", ")}
        </button>
      )}
    </div>
  )
}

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
