"use client"

import { Note } from "@/components/counter"
import type { SectionSources } from "@/lib/counter/adapters/types"
import type {
  CountSessionEntry,
  CountSessionSections,
} from "@/lib/counter/adapters/stock-counts"
import { useCountEntry } from "@/lib/counter/use-count-entry"
import { CountSessionBody } from "@/app/dashboard/(counter)/operations/inventory/counts/[id]/count-session-body"

/**
 * COUNTING, on the surface you count from.
 *
 * This page was handed an `entry` section from the day it was written and
 * rendered nothing from it. So `/m/operations/inventory/count/new` opened a
 * session, pushed the owner here, and here had no box to type a number into —
 * you could start a count on a phone and then not count. That is why "Start
 * the count" on the Counter inventory pages still pointed at the pre-Counter
 * `/m/count`, and why it can stop.
 *
 * The prototype does not draw this. `P.countsession.phone()` shows a CLOSED
 * count — a masthead, two cells and "Biggest gaps" — which is the review, not
 * the walk. The design does say where the typing belongs, in `P.countnew`'s
 * own words: "the desk is for choosing the shape of the count, not for typing
 * 31 numbers into a table". A phone in a walk-in is the other half of that
 * sentence.
 *
 * The rows are `.mli` — the phone's own two-column list, name on the left and
 * the value on the right — with the value slot holding the box instead of a
 * figure. Nothing new is invented for the layout; `.mqty` narrows `.search`
 * from its 214px desk minimum to something that fits beside an ingredient
 * name at 390px, and that is the whole of the CSS.
 */
function PhoneCountEntry({ entry }: { entry: CountSessionEntry }) {
  const { values, saved, setValue, commit, finish, finishing, finishLabel, finishError } =
    useCountEntry(entry)

  return (
    <>
      <div className="mlist">
        {entry.rows.map((r) => (
          <div className="mli" key={r.ingredientId}>
            <div>
              <b>{r.name}</b>
              {/*
                * The category is where to find the thing, which is what a
                * reader walking the shelves is actually using this line for.
                * A failed save replaces it, because a line that did not save
                * is the only thing more urgent than where it lives.
                */}
              <span>
                {saved[r.ingredientId] === "failed" ? "Not saved. Try again." : r.billName ? `${r.category} · ${r.billName}` : r.category}
              </span>
            </div>
            <label className="search mqty">
              <input
                type="text"
                inputMode="decimal"
                disabled={!entry.open || finishing}
                value={values[r.ingredientId] ?? ""}
                aria-label={`${r.name} entered, in ${r.unitWord}`}
                placeholder={r.unitWord}
                onChange={(e) => setValue(r.ingredientId, e.target.value)}
                onBlur={() => commit(r)}
              />
            </label>
          </div>
        ))}
      </div>

      <button
        className="mbtn mbtn--primary"
        type="button"
        disabled={!entry.open || finishing}
        onClick={finish}
      >
        {finishLabel}
      </button>

      {finishError ? <p role="alert">{finishError}</p> : null}
      <Note>{entry.note}</Note>
    </>
  )
}

/** One inventory on a phone: the same blocks the desk draws, with this surface's own boxes to type into. */
export function CounterPhoneCountSessionClient({
  title,
  sections,
  canMove = false,
}: {
  title: string
  sections: SectionSources<CountSessionSections>
  /** An owner, who can move a finished count to another week. */
  canMove?: boolean
}) {
  return (
    <>
      <h2 className="mtitle">{title}</h2>
      <CountSessionBody sections={sections} canMove={canMove} entry={(e) => <PhoneCountEntry entry={e} />} />
    </>
  )
}
