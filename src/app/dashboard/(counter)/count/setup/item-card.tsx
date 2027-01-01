"use client"

import dynamic from "next/dynamic"
import { LoadingBlock } from "@/components/counter"
import { useAct } from "@/components/counter/ui"
import { saveCountItemSetup } from "@/lib/counter/actions/count"
import type { SetupData, SetupItem } from "@/lib/counter/adapters/count"
import { checkRows, isChanged, layersOf, needsSize, type SizeRow } from "@/lib/counter/item-sizes"
import { Btn, useSay } from "../kit/bits"
import { CardView } from "../kit/board"
import { Photo } from "../photo"
import { Sizes } from "./sizes"
import { failWords, placeLabel } from "./words"

// The two tabs behind the first are fetched when they are opened.
const CrewSee = dynamic(() => import("./crew-see").then((m) => m.CrewSee), { loading: () => <LoadingBlock /> })
const NamesMore = dynamic(() => import("./names-more").then((m) => m.NamesMore), { loading: () => <LoadingBlock /> })

const TABS = [
  { key: "sizes", label: "How it\u2019s counted" },
  { key: "crew", label: "The crew see" },
  { key: "more", label: "Names and more" },
]

/** One item: how much its boxes hold, what the crew are shown, and where and in what word it is said. */
export function ItemCard({ item, stores, twins, placeIds, rows, onRows, tab, onTab, onBack, onGone }: {
  item: SetupItem
  stores: SetupData["stores"]
  /** The same item, kept in another place as well. */
  twins: SetupItem[]
  /** Its place's items in walk order, to put it back where it stood. */
  placeIds: string[]
  /** Its boxes as shown: the saved ones, or a change not saved yet. */
  rows: SizeRow[]
  /** Null drops the change. */
  onRows: (rows: SizeRow[] | null) => void
  tab: string | null
  onTab: (tab: string) => void
  onBack?: () => void
  onGone: () => void
}) {
  const say = useSay()
  const { act, busy } = useAct()
  const at = TABS.some((t) => t.key === tab) ? tab! : "sizes"
  const changed = isChanged(rows, item)
  const check = checkRows(rows, item)

  const save = () => {
    let said = "Saved"
    act("save", async () => {
      const r = await saveCountItemSetup({ id: item.id, area: item.area, layers: layersOf(rows, item) })
      if (r.ok && r.message) said = r.message
      return r
    }, {
      onDone: () => {
        onRows(null)
        say(said)
      },
      onFailed: (error) => say(failWords(error), { bad: true }),
    })
  }

  const foot = at === "sizes" && (changed || needsSize(item)) ? (
    <>
      <span className="ini-foot" role="status">
        {!check.ok ? <span className="bad">{check.error}</span>
          : !changed ? "Add the size, then save it."
          : check.layers.some((l) => l.unsized) ? "A box with no size is kept as typed and left out of the total."
          : "Not saved yet"}
      </span>
      {changed ? <Btn quiet disabled={busy} onClick={() => onRows(null)}>Put it back</Btn> : null}
      <Btn go icon="tick" disabled={busy || !changed || !check.ok} onClick={save}>{busy ? "Saving" : "Save"}</Btn>
    </>
  ) : undefined

  return (
    <CardView
      title={item.name}
      sub={twins.length > 0 ? `${placeLabel(item.place)}, also in ${twins.map((t) => placeLabel(t.place)).join(" and ")}` : placeLabel(item.place)}
      lead={<Photo rawName={item.rawName} name={item.name} ingredientId={item.ingredientId} hasPhoto={item.hasPhoto} lg />}
      tabs={TABS}
      tab={at}
      onTab={onTab}
      onBack={onBack}
      at={item.id}
      foot={foot}
    >
      {at === "sizes" ? <Sizes item={item} rows={rows} onRows={onRows} />
        : at === "crew" ? <CrewSee item={item} />
        : <NamesMore item={item} stores={stores} placeIds={placeIds} onGone={onGone} />}
    </CardView>
  )
}
