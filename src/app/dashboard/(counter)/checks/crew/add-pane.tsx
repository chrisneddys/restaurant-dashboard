"use client"

import { useState, type FormEvent } from "react"
import { Button, Tabs, type ActState } from "@/components/counter/ui"
import { addCrewMember } from "@/lib/counter/actions/checks"
import { normalizeUsPhone } from "@/lib/checks/text"
import { freePin, pinProblem, pinsAt, type CrewPerson } from "@/lib/checks/crew-people"
import { Icon } from "../kit"
import { CrewIcon, PinInput, type Save } from "./crew-bits"

/** Someone who is not in Harri. They can sign in as soon as they are added. */
export function AddPane({
  stores,
  store,
  people,
  startName,
  save,
  state,
  onAdded,
  onClose,
}: {
  stores: Array<{ id: string; name: string }>
  store: string
  people: CrewPerson[]
  /** A name typed into the search that nobody has. */
  startName: string
  save: Save
  state: ActState
  onAdded: (who: { storeId: string; pin: string }) => void
  /** Left out on a phone, where Back closes it. */
  onClose?: () => void
}) {
  const [storeId, setStoreId] = useState(store || stores[0].id)
  const [v, setV] = useState({ firstName: startName, lastName: "", phone: "", email: "" })
  const [pin, setPin] = useState(() => freePin(pinsAt(people, storeId)))
  const [wrong, setWrong] = useState<string | null>(null)
  const taken = pinsAt(people, storeId)
  const problem = pinProblem(pin, taken)
  const name = v.firstName.trim()

  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (!name || pin.length !== 4 || problem) return
    if (v.phone.trim() && normalizeUsPhone(v.phone) === null) return setWrong("That phone number needs 10 digits, area code first.")
    if (v.email.trim() && !/^\S+@\S+\.\S+$/.test(v.email.trim())) return setWrong("That email does not look right.")
    save("add", () => addCrewMember({ storeId, ...v, pin }), { said: `${name} can sign in now.`, onDone: () => onAdded({ storeId, pin }) })
  }
  const field = (k: keyof typeof v, label: string, type: string, hint = "") => (
    <label className="cwc-field is-wide">
      <span>{label}</span>
      <input
        type={type}
        autoComplete="off"
        placeholder={hint}
        autoFocus={k === "firstName"}
        value={v[k]}
        onChange={(e) => {
          setWrong(null)
          setV((x) => ({ ...x, [k]: e.target.value }))
        }}
      />
    </label>
  )
  return (
    <>
      <div className="ckk-head">
        <div>
          <b>Add someone</b>
          <small>They can sign in as soon as you add them</small>
        </div>
        {onClose && (
          <button type="button" className="cwc-x" aria-label="Close" onClick={onClose}>
            <Icon name="x" />
          </button>
        )}
      </div>
      <form className="ckk-scroll ckk-swap cwc-body is-add" noValidate onSubmit={submit}>
        <div>
          {field("firstName", "First name", "text")}
          {field("lastName", "Last name", "text")}
          {field("phone", "Phone", "tel", "Best way to send a PIN")}
          {field("email", "Email", "email")}
          {wrong && (
            <p className="cwc-note ckk-bad" role="alert">
              {wrong}
            </p>
          )}
          <div className="cwc-pickstore">
            <Tabs label="Store" active={storeId} onSelect={setStoreId} items={stores.map((s) => ({ key: s.id, label: s.name }))} />
          </div>
        </div>
        <div className="cwc-box">
          <div className="cwc-box__in">
            <div className="cwc-box__top">
              <b>Their PIN</b>
              <Button variant="quiet" className="cwc-quiet" onClick={() => setPin(freePin(new Set([...taken, pin])))}>
                <CrewIcon name="dice" />
                Pick another
              </Button>
            </div>
            <PinInput value={pin} onChange={setPin} />
            <p className={problem ? "ckk-bad" : undefined} aria-live="polite">
              {problem ?? "Or type four numbers you like."}
            </p>
            <Button type="submit" variant="primary" className="cwc-wide" state={state} disabled={!name || pin.length !== 4 || Boolean(problem)}>
              Add {name || "them"}
            </Button>
          </div>
        </div>
      </form>
    </>
  )
}
