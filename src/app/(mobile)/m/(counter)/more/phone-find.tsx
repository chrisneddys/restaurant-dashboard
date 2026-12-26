"use client"

import { useState, type ReactNode } from "react"
import { useSurfaceHref } from "@/components/counter"
import { useFind } from "@/lib/counter/use-find"
import { OpenRow, OpenRows } from "@/app/dashboard/(counter)/money-ui"
import { Block } from "@/app/dashboard/(counter)/record-ui"

/**
 * Search, at the top of More: an invoice, vendor, item, person or order by
 * name or number. While something is typed the results take the place of the
 * list of pages (`children`); clearing it brings the list back.
 */
export function PhoneFind({ children }: { children: ReactNode }) {
  const href = useSurfaceHref()
  const [typed, setTyped] = useState("")
  const { groups, state } = useFind(typed)
  return (
    <div className="lk-find">
      <input
        className="lk-input"
        type="search"
        enterKeyHint="search"
        autoComplete="off"
        value={typed}
        onChange={(e) => setTyped(e.target.value)}
        placeholder="Find an invoice, item, dish or person"
        aria-label="Find an invoice, vendor, item, person or order"
      />
      {state === "idle" ? (
        children
      ) : (
        <>
          {groups.map((g) => (
            <Block key={g.title} title={g.title}>
              <OpenRows label={g.title}>
                {g.rows.map((r) => (
                  <OpenRow key={r.key} title={r.title} sub={r.sub} end={r.end || undefined} href={href(r.href)} />
                ))}
              </OpenRows>
            </Block>
          ))}
          {groups.length === 0 ? (
            <p className="lk-note" role="status">
              {state === "looking" ? "Looking…" : state === "failed" ? "Search didn’t load. Try again." : `Nothing matches “${typed.trim()}”.`}
            </p>
          ) : null}
        </>
      )}
    </div>
  )
}
