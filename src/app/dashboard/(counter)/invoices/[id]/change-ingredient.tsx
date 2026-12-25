"use client"

import { useEffect, useId, useState } from "react"
import { ModalDialog } from "@/components/counter/modal-dialog"
import { Button, ButtonRow, useAct } from "@/components/counter/ui"
import { changeLineIngredient, openIngredientPicker } from "@/lib/counter/actions/invoice-line"

const SHOWN = 8

/**
 * "Wrong ingredient?": what the bill calls it, what it is linked to, and the
 * account's ingredients to pick from. The list is read when this opens.
 */
export function ChangeIngredient({ lineId, billed, item, vendor, onClose }: { lineId: string; billed: string; item: string | null; vendor: string; onClose: () => void }) {
  const titleId = useId()
  const [items, setItems] = useState<Array<{ id: string; name: string }> | null>(null)
  const [failed, setFailed] = useState<string | null>(null)
  const [find, setFind] = useState("")
  const [picked, setPicked] = useState<{ id: string; name: string } | null>(null)
  const { act, stateOf, busy, error } = useAct()

  useEffect(() => {
    let live = true
    openIngredientPicker().then(
      (r) => live && (r.ok ? setItems(r.items) : setFailed(r.error)),
      () => live && setFailed("The list did not load. Close this and try again."),
    )
    return () => {
      live = false
    }
  }, [])

  const q = find.trim().toLowerCase()
  const matches = (items ?? []).filter((i) => i.name !== item && i.name.toLowerCase().includes(q))
  const save = (key: string, itemId: string | null) => act(key, () => changeLineIngredient({ lineId, itemId }), { done: "Saved", onDone: onClose })
  const said = failed ?? (error === "network" ? "That didn't save. Try again." : error)

  return (
    <ModalDialog className="iv-pick" onClose={busy ? undefined : onClose} aria-labelledby={titleId}>
      <h2 id={titleId}>{item ? "Wrong ingredient?" : "Link this line"}</h2>
      <p>
        The bill says <b>{billed}</b>. {item ? <>It is linked to <b>{item}</b>.</> : "It is not linked yet."}
      </p>
      <input type="search" value={find} placeholder="Find an ingredient" aria-label="Find an ingredient" autoFocus onChange={(e) => { setFind(e.target.value); setPicked(null) }} />
      {items === null && !failed ? <p role="status">Loading your ingredients</p> : null}
      <ul>
        {matches.slice(0, SHOWN).map((i) => (
          <li key={i.id}>
            <button type="button" aria-pressed={picked?.id === i.id} onClick={() => setPicked(i)}>{i.name}</button>
          </li>
        ))}
      </ul>
      {matches.length > SHOWN ? <p>{matches.length - SHOWN} more. Type to narrow it down.</p> : null}
      {items !== null && matches.length === 0 ? <p>No ingredient matches that.</p> : null}
      <p>This changes every {vendor} bill with the same item, past and future, and the food cost that comes from them.</p>
      {said ? <p className="iv-pick__bad" role="alert">{said}</p> : null}
      <ButtonRow>
        <Button variant="primary" disabled={!picked || busy} state={stateOf("save")} doneLabel="Saved" onClick={() => picked && save("save", picked.id)}>
          {picked ? `Link to ${picked.name}` : "Pick an ingredient"}
        </Button>
        {item ? (
          <Button disabled={busy} state={stateOf("off")} doneLabel="Link removed" onClick={() => save("off", null)}>
            Just remove the link
          </Button>
        ) : null}
        <Button variant="quiet" disabled={busy} onClick={onClose}>Cancel</Button>
      </ButtonRow>
    </ModalDialog>
  )
}
