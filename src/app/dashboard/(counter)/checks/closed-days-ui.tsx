"use client"

import { useId, useState } from "react"
import { setStoresClosed } from "@/lib/counter/actions/checks"
import type { TodayData } from "@/lib/counter/adapters/checks"
import { actMarks, useAct } from "@/components/counter/ui"
import { OutcomeLine, type Outcome } from "./checks-ui"

/**
 * Days a store is shut, set ahead of time (Christmas, the week before), so its
 * checks never open and never count as missed. Shared by the desk and phone
 * Store checks page.
 */

type Days = TodayData["closedDays"]

/** The apps and the website keep selling on a day marked closed only here. */
function CloseTheAppsToo() {
  return (
    <p className="ck-meta">
      Also close this day in Uber Eats, DoorDash, Grubhub and Otter. The dashboard cannot do that for you.
    </p>
  )
}

/** "Nobody is on the schedule for Fri Dec 25": a question, never done without the owner's tap. */
export function ClosedDayOffers({ days }: { days: Days }) {
  if (days.offers.length === 0) return null
  return (
    <div className="ck-sum">
      <h3>Closed on {days.offers.map((o) => o.label).join(" and ")}?</h3>
      {days.offers.map((o) => (
        <Offer key={`${o.day}-${o.storeIds.join()}`} offer={o} />
      ))}
      <CloseTheAppsToo />
    </div>
  )
}

function Offer({ offer }: { offer: Days["offers"][number] }) {
  const { act, stateOf, busy } = useAct()
  const [outcome, setOutcome] = useState<Outcome>(null)
  return (
    <div className="ck-spread">
      <span className="ck-meta">
        Nobody is on the schedule at {offer.names} on {offer.label}. Mark it closed and that day&apos;s checks won&apos;t
        count as missed.
      </span>
      <span className="ck-row">
        <button
          {...actMarks(stateOf("go"))}
          type="button"
          className="btn"
          disabled={busy}
          onClick={() =>
            act("go", async () => {
              const r = await setStoresClosed({ storeIds: offer.storeIds, day: offer.day, closed: true })
              setOutcome(r.ok ? null : { ok: false, text: r.error })
              return r
            })
          }
        >
          Yes, closed {offer.label}
        </button>
        <OutcomeLine outcome={outcome} />
      </span>
    </div>
  )
}

/** The days already marked, each with a way back, and a form to add one. */
export function ClosedDaysAhead({ days }: { days: Days }) {
  const { act, stateOf, busy } = useAct()
  const [outcome, setOutcome] = useState<Outcome>(null)
  const [day, setDay] = useState("")
  const [store, setStore] = useState("all")
  const id = useId()
  if (days.stores.length === 0) return null
  const set = days.set
  return (
    <div className="ck-closed">
        <p className="ck-meta">Closing for a holiday? Set the day ahead and its checks won&apos;t count as missed.</p>
        <CloseTheAppsToo />
        {set.map((s) => (
          <div key={s.day} className="ck-spread">
            <span>
              <b>{s.label}</b> · {s.names} closed
            </span>
            <button
              {...actMarks(stateOf(s.day))}
              type="button"
              className="ck-link"
              disabled={busy}
              onClick={() =>
                act(s.day, async () => {
                  const r = await setStoresClosed({ storeIds: s.storeIds, day: s.day, closed: false })
                  setOutcome(r.ok ? null : { ok: false, text: r.error })
                  return r
                })
              }
            >
              Open again
            </button>
          </div>
        ))}
        <div className="ck-closed__form">
          <label htmlFor={`${id}-day`}>
            <span className="ck-meta">Day</span>
            <input
              id={`${id}-day`}
              className="ck-input"
              type="date"
              min={days.min}
              max={days.max}
              value={day}
              onChange={(e) => setDay(e.target.value)}
            />
          </label>
          <label htmlFor={`${id}-store`}>
            <span className="ck-meta">Store</span>
            <select id={`${id}-store`} className="ck-input" value={store} onChange={(e) => setStore(e.target.value)}>
              {days.stores.length > 1 && <option value="all">All stores</option>}
              {days.stores.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </label>
          <button
            {...actMarks(stateOf("add"))}
            type="button"
            className="btn"
            disabled={busy || day === ""}
            onClick={() =>
              act("add", async () => {
                const picked = days.stores.filter((s) => s.id === store)
                const r = await setStoresClosed({
                  storeIds: (picked.length > 0 ? picked : days.stores).map((s) => s.id),
                  day,
                  closed: true,
                })
                setOutcome(r.ok ? null : { ok: false, text: r.error })
                if (r.ok) setDay("")
                return r
              })
            }
          >
            Mark closed
          </button>
        </div>
        <OutcomeLine outcome={outcome} />
      </div>
  )
}
