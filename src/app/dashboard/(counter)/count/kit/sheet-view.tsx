"use client"

import { useEffect, useState } from "react"
import { LoadingBlock } from "@/components/counter"
import type { Sheet, SheetRow } from "@/lib/counter/adapters/inventory-plain"
import { openSheet, type Loaded } from "@/lib/counter/actions/inventory-plain"
import { PLACES } from "@/lib/inventory/places"
import { Photo } from "../photo"
import { Acts, Btn, Empty, Fact, ListHead } from "./bits"

const FAILED = "This did not load. Try again."

/**
 * One finished inventory exactly as typed, in the order the crew walk
 * (Freezer, Fridge, Dry shelf, Drinks), each line beside the inventory before
 * it. Read when it is first shown (`openSheet`), never with the page.
 */
export function SheetView({ storeId, countId }: { storeId: string; countId: string }) {
  // Another inventory starts over, so one sheet is never seen under another's name.
  return <SheetOpen key={`${storeId}/${countId}`} storeId={storeId} countId={countId} />
}

function SheetOpen({ storeId, countId }: { storeId: string; countId: string }) {
  const [got, setGot] = useState<Loaded<Sheet> | null>(null)
  const [tries, setTries] = useState(0)
  useEffect(() => {
    let live = true
    openSheet({ storeId, countId }).then(
      (r) => live && setGot(r),
      () => live && setGot({ ok: false, error: FAILED }),
    )
    return () => {
      live = false
    }
  }, [storeId, countId, tries])
  if (!got) return <LoadingBlock />
  if (!got.ok) {
    return (
      <div role="alert">
        <Empty>{got.error}</Empty>
        <Acts middle><Btn onClick={() => { setGot(null); setTries(tries + 1) }}>Try again</Btn></Acts>
      </div>
    )
  }
  const { rows, first } = got.data
  if (rows.length === 0) return <Empty>Nothing was entered on this one.</Empty>
  return (
    <>
      {PLACES.map((p) => {
        const mine = rows.filter((r) => r.place === p.id)
        if (mine.length === 0) return null
        return (
          <section key={p.id} aria-label={p.label}>
            <ListHead aside={`${mine.length} ${mine.length === 1 ? "item" : "items"}`}>{p.label}</ListHead>
            {mine.map((r, i) => (
              <Fact
                key={r.id}
                d={i}
                lead={<Photo rawName={r.rawName} name={r.name} ingredientId={r.id} hasPhoto={r.hasPhoto} lg />}
                title={r.name}
                sub={beforeWords(r, first)}
                end={r.typed}
                endSub={r.change ?? undefined}
              />
            ))}
          </section>
        )
      })}
    </>
  )
}

/** "100 buns in all. Last time 120 buns": the total only when it is not what was typed. */
export function beforeWords(r: Pick<SheetRow, "typed" | "comesTo" | "before" | "hadBefore">, first: boolean): string {
  const all = r.comesTo && r.comesTo !== r.typed ? `${r.comesTo} in all. ` : ""
  if (first) return `${all}First inventory`
  if (r.before) return `${all}Last time ${r.before}`
  return `${all}${r.hadBefore ? "Can\u2019t compare with last time" : "Not entered last time"}`
}
