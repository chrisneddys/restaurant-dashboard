"use client"

import { useRef, useState, type CSSProperties, type FormEvent, type RefObject } from "react"
import { IntentLink } from "@/components/counter/shell/intent-link"
import { useSurfaceHref } from "@/components/counter"
import { Button, Tabs, type ActState } from "@/components/counter/ui"
import { emailCrewPin } from "@/lib/counter/actions/checks"
import { changeCrewPin, savePerson, setPersonActive, setPersonCanCount, undoPersonOff } from "@/lib/counter/actions/checks-crew"
import { personHref } from "@/lib/counter/links"
import { shortDay } from "@/lib/counter/when"
import { formatUsPhone, normalizeUsPhone } from "@/lib/checks/text"
import { freePin, fullName, isOn, isStuck, listWords, midSentence, pinProblem, pinsAt, type CrewPerson, type CrewSpot } from "@/lib/checks/crew-people"
import { Face, Icon, SwitchRow } from "../kit"
import { CrewIcon, PinCards, PinInput, type Save } from "./crew-bits"
import { TextSheet, type TextKind } from "./text-sheet"

type PaneProps = {
  person: CrewPerson
  people: CrewPerson[]
  /** The store tab, so someone at two stores opens on that store's PIN. */
  store: string
  days: string[]
  emailReady: boolean
  /** Just added: show their PIN straight away. */
  fresh: boolean
  save: Save
  stateOf: (key: string) => ActState
}

const everywhere = (stores: string[]) => (stores.length === 2 ? "both stores" : `all ${stores.length} stores`)

/** One person: their PIN, how to reach them, what they can do, and the last 14 days. */
export function PersonPane({ person: p, people, store, days, emailReady, fresh, save, stateOf }: PaneProps) {
  const href = useSurfaceHref()
  const [at, setAt] = useState<string | null>(null)
  const [text, setText] = useState<TextKind | null>(null)
  const phoneBox = useRef<HTMLInputElement>(null)
  const spot = p.spots.find((s) => s.storeId === (at ?? store)) ?? p.spots.find((s) => s.active) ?? p.spots[0]
  const on = isOn(p)
  const stores = p.spots.map((s) => s.store)
  const working = p.spots.filter((s) => s.active)
  const counts = working.some((s) => s.canCount)

  const signIn = () => {
    if (!on) {
      save("active", () => setPersonActive({ crewIds: p.spots.map((s) => s.crewId), active: true }), {
        said: `${p.firstName} can sign in again, with a new PIN.`,
      })
      return
    }
    const was = working.map((s) => ({ crewId: s.crewId, pin: s.pin ?? "", canCount: s.canCount }))
    const crewIds = was.map((w) => w.crewId)
    save("active", () => setPersonActive({ crewIds, active: false }), {
      patch: { crewIds, spot: { active: false, canCount: false, offReason: "Turned off by owner" } },
      said: `${p.firstName} can’t sign in any more${working.length > 1 ? `, at ${everywhere(working.map((s) => s.store))}` : ""}.`,
      undo: was.every((w) => w.pin)
        ? () => save("active", () => undoPersonOff(was), { said: `${p.firstName}’s PIN works again.`, ownWords: true })
        : undefined,
    })
  }

  const inventory = () => {
    const crewIds = working.map((s) => s.crewId)
    save("count", () => setPersonCanCount({ crewIds, canCount: !counts }), { patch: { crewIds, spot: { canCount: !counts } } })
  }

  const storeWords = listWords(stores)
  return (
    <>
      <div className="ckk-head">
        <Face name={fullName(p)} size={40} />
        <div>
          <b>{fullName(p)}</b>
          <small>
            {storeWords}, {p.fromHarri ? "from Harri" : "added by you"}.{" "}
            {p.last ? `Last check ${midSentence(p.last)}` : p.longAgo ? "No checks in the last year" : "No checks yet"}
          </small>
        </div>
        <IntentLink className="cu-btn cu-btn--quiet cwc-quiet" href={href(personHref(spot.crewId))}>
          Profile
        </IntentLink>
      </div>
      <div className="ckk-scroll ckk-swap cwc-body">
        <div className="cwc-box">
          {p.spots.length > 1 && (
            <Tabs label="Store" active={spot.storeId} onSelect={setAt} items={p.spots.map((s) => ({ key: s.storeId, label: s.store }))} />
          )}
          <PinBox
            key={spot.crewId}
            person={p}
            spot={spot}
            people={people}
            emailReady={emailReady}
            fresh={fresh}
            save={save}
            stateOf={stateOf}
            onText={() => setText("pin")}
            onAddPhone={() => phoneBox.current?.focus()}
          />
        </div>
        <div>
          <Contact person={p} save={save} phoneBox={phoneBox} />
          <SwitchRow
            on={on}
            title="Can sign in"
            hint={
              stores.length > 1
                ? `${on ? "Works" : "Off"} at ${listWords(on ? working.map((s) => s.store) : stores)}`
                : on
                  ? "Their PIN works"
                  : "Their PIN is off"
            }
            disabled={stateOf("active") === "busy"}
            onToggle={signIn}
          />
          {on && (
            <SwitchRow
              on={counts}
              title="Does inventory"
              hint={counts ? "Their PIN opens inventory too" : "Their PIN only opens checks"}
              disabled={stateOf("count") === "busy"}
              onToggle={inventory}
            />
          )}
          {spot.active && p.phone && spot.link && (
            <div className="cwc-texts">
              <Button onClick={() => setText("how")}>Text the how-to</Button>
              {spot.canCount && spot.pin && (
                <Button className="ckk-in" onClick={() => setText("inventory")}>
                  Text inventory link
                </Button>
              )}
            </div>
          )}
        </div>
        <LastDays person={p} days={days} />
      </div>
      {text && <TextSheet person={p} spot={spot} kind={text} onClose={() => setText(null)} />}
    </>
  )
}

function PinBox({
  person: p,
  spot,
  people,
  emailReady,
  fresh,
  save,
  stateOf,
  onText,
  onAddPhone,
}: Pick<PaneProps, "person" | "people" | "emailReady" | "fresh" | "save" | "stateOf"> & { spot: CrewSpot; onText: () => void; onAddPhone: () => void }) {
  const [show, setShow] = useState(fresh)
  /** The new PIN being typed, or null when nobody is changing it. */
  const [next, setNext] = useState<string | null>(null)

  if (!spot.active) {
    const harriOff = /harri/i.test(spot.offReason ?? "")
    return (
      <div className="cwc-box__in ckk-in" key="off">
        <p>
          <b>
            {p.firstName} can’t sign in{p.spots.length > 1 ? ` at ${spot.store}` : ""}.
          </b>{" "}
          {spot.offReason === "Turned off by owner" ? "You switched them off." : spot.offReason ? `${spot.offReason}.` : ""}
        </p>
        <PinCards pin="" shown={false} dim />
        <Button
          variant="primary"
          className="cwc-wide"
          state={stateOf("back")}
          onClick={() =>
            save("back", () => setPersonActive({ crewIds: [spot.crewId], active: true }), { said: `${p.firstName} can sign in again, with a new PIN.` })
          }
        >
          Turn back on
        </Button>
        {harriOff && <small>If Harri still doesn’t list them, the next Harri update switches them off again.</small>}
      </div>
    )
  }

  if (next !== null) {
    const taken = pinsAt(people, spot.storeId, spot.crewId)
    const problem = next === spot.pin ? null : pinProblem(next, taken)
    const change = (e: FormEvent) => {
      e.preventDefault()
      if (next.length < 4 || next === spot.pin || problem) return
      const old = { pin: spot.pin, emailedAt: spot.emailedAt }
      setNext(null)
      setShow(true)
      save("pin", () => changeCrewPin({ crewId: spot.crewId, pin: next }), {
        patch: { crewIds: [spot.crewId], spot: { pin: next, emailedAt: null } },
        said: `PIN changed. Send it to ${p.firstName}.`,
        undo: old.pin
          ? () =>
              save("pin", () => changeCrewPin({ crewId: spot.crewId, pin: old.pin!, emailedAt: old.emailedAt }), {
                patch: { crewIds: [spot.crewId], spot: old },
                said: "The old PIN is back.",
              })
          : undefined,
      })
    }
    return (
      <form className="cwc-box__in" onSubmit={change}>
        <div className="cwc-box__top">
          <b>New PIN</b>
          <Button variant="quiet" className="cwc-quiet" onClick={() => setNext(freePin(new Set([...taken, next])))}>
            <CrewIcon name="dice" />
            Pick one for me
          </Button>
        </div>
        <PinInput value={next} onChange={setNext} autoFocus />
        <p className={problem ? "ckk-bad" : undefined} aria-live="polite">
          {problem ?? "Type four numbers, or let us pick."}
        </p>
        <div className="cwc-two">
          <Button onClick={() => setNext(null)}>Cancel</Button>
          <Button type="submit" variant="primary" disabled={next.length < 4 || next === spot.pin || Boolean(problem)}>
            Save PIN
          </Button>
        </div>
      </form>
    )
  }

  const stuck = isStuck(p)
  return (
    <div className="cwc-box__in">
      <div className="cwc-box__top">
        <b>PIN</b>
        <Button variant="quiet" className="cwc-quiet" aria-pressed={show} onClick={() => setShow((v) => !v)}>
          <CrewIcon name="eye" />
          {show ? "Hide" : "Show"}
        </Button>
      </div>
      <PinCards pin={spot.pin ?? ""} shown={show} />
      {stuck && <p className="ckk-bad">There is no way to send {p.firstName} this PIN.</p>}
      {p.phone ? (
        <Button variant="primary" className="cwc-wide" onClick={onText}>
          <Icon name="msg" />
          Text PIN
        </Button>
      ) : (
        <Button variant={stuck ? "primary" : "plain"} className="cwc-wide" onClick={onAddPhone}>
          <Icon name="phone" />
          Add a phone number
        </Button>
      )}
      {!stuck && (
        <Button
          variant={!p.phone && p.email && emailReady ? "primary" : "plain"}
          className="cwc-wide"
          disabled={!p.email || !emailReady}
          state={stateOf("email")}
          doneLabel="PIN emailed"
          onClick={() => save("email", () => emailCrewPin({ crewId: spot.crewId }))}
        >
          {stateOf("email") !== "busy" && <Icon name="mail" />}
          Email PIN
        </Button>
      )}
      {!emailReady && <small>PIN emails are not switched on for the dashboard yet, so text the PIN or read it here.</small>}
      <div className="cwc-box__foot">
        <small>{spot.emailedAt ? `Emailed ${shortDay(new Date(spot.emailedAt))}` : "Not emailed yet"}</small>
        <Button variant="quiet" className="cwc-quiet" onClick={() => setNext(spot.pin ?? "")}>
          <CrewIcon name="dice" />
          Change PIN
        </Button>
      </div>
    </div>
  )
}

type Details = { firstName: string; lastName: string; phone: string; email: string }

/** Name, phone and email, changed where they stand. Save shows beside whatever changed. */
function Contact({ person: p, save, phoneBox }: { person: CrewPerson; save: Save; phoneBox: RefObject<HTMLInputElement | null> }) {
  const now: Details = { firstName: p.firstName, lastName: p.lastName, phone: p.phone ? formatUsPhone(p.phone) : "", email: p.email }
  const [edit, setEdit] = useState<Partial<Details>>({})
  const [wrong, setWrong] = useState<string | null>(null)
  const need = isStuck(p)
  const crewIds = p.spots.map((s) => s.crewId)

  const submit = (e: FormEvent) => {
    e.preventDefault()
    const v = { ...now, ...edit }
    if (!v.firstName.trim()) return setWrong("A first name is needed.")
    const phone = v.phone.trim() ? normalizeUsPhone(v.phone) : ""
    if (phone === null) return setWrong("That phone number needs 10 digits, area code first.")
    if (v.email.trim() && !/^\S+@\S+\.\S+$/.test(v.email.trim())) return setWrong("That email does not look right.")
    // Only what was changed is sent, so nothing else can be overwritten.
    const all: Details = { firstName: v.firstName.trim(), lastName: v.lastName.trim(), email: v.email.trim(), phone }
    const old: Details = { firstName: p.firstName, lastName: p.lastName, email: p.email, phone: p.phone }
    const keys = (Object.keys(all) as Array<keyof Details>).filter((k) => all[k] !== old[k])
    const only = (from: Details): Partial<Details> => Object.fromEntries(keys.map((k) => [k, from[k]]))
    if (keys.length === 0) return setEdit({})
    const to = only(all)
    const was = only(old)
    const typed = edit
    setWrong(null)
    setEdit({})
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
    save("contact", () => savePerson({ crewIds, changes: to }), {
      patch: { crewIds, person: to },
      said: "Saved",
      // What was typed goes back in the boxes, so nothing has to be typed twice.
      onFailed: () => setEdit(typed),
      // Each store gets back what it held, not what the other one did.
      undo: () => save("contact", async () => {
        const done = await Promise.all(p.spots.map((s) => savePerson({ crewIds: [s.crewId], changes: { ...was, ...("phone" in was && { phone: s.phone }), ...("email" in was && { email: s.email }) } })))
        return done.find((r) => !r.ok) ?? done[0]
      }, { patch: { crewIds, person: was }, said: "Put back" }),
    })
  }

  const field = (k: keyof Details, label: string, type: string, box?: RefObject<HTMLInputElement | null>) => {
    const value = edit[k] ?? now[k]
    return (
      <label className={`cwc-field${need && k === "phone" ? " is-need" : ""}`}>
        <span>{label}</span>
        <input
          ref={box}
          type={type}
          autoComplete="off"
          placeholder={now[k] ? "" : `Add ${label.toLowerCase()}`}
          value={value}
          onChange={(e) => {
            setWrong(null)
            setEdit((x) => ({ ...x, [k]: e.target.value }))
          }}
        />
        {value !== now[k] && (
          <Button type="submit" variant="primary" className="ckk-in">
            Save
          </Button>
        )}
      </label>
    )
  }
  const renamed = (edit.firstName ?? now.firstName) !== now.firstName || (edit.lastName ?? now.lastName) !== now.lastName
  return (
    <form noValidate onSubmit={submit}>
      <div className="cwc-names">
        {field("firstName", "First", "text")}
        {field("lastName", "Last", "text")}
      </div>
      {field("phone", "Phone", "tel", phoneBox)}
      {field("email", "Email", "email")}
      {wrong ? (
        <p className="cwc-note ckk-bad" role="alert">
          {wrong}
        </p>
      ) : (
        p.fromHarri && renamed && <p className="cwc-note">Harri sets this name. Change it there too, or the next update puts it back.</p>
      )}
    </form>
  )
}

/** The last 14 business days, a square for each Morning and Night they worked on. */
function LastDays({ person: p, days }: { person: CrewPerson; days: string[] }) {
  const n = p.mornings.length + p.nights.length
  const rows = [
    ["Morning", new Set(p.mornings)],
    ["Night", new Set(p.nights)],
  ] as const
  return (
    <section className="cwc-days">
      <h4>
        <b>Last 14 days</b>
        <span>{n === 0 ? "No checks" : `Worked on ${n} ${n === 1 ? "check" : "checks"}`}</span>
      </h4>
      <div className="cwc-sq" aria-hidden>
        {rows.map(([name, on]) => (
          <div key={name} className="cwc-sq__row">
            <em>{name}</em>
            {days.map((d, i) => (
              <i key={d} className={on.has(d) ? "is-on" : undefined} style={{ "--i": Math.floor(i / 2) } as CSSProperties} title={`${shortDay(d)}, ${name}`} />
            ))}
          </div>
        ))}
        <div className="cwc-sq__row">
          <em>{shortDay(days[0]).split(" ")[0]}</em>
          {days.map((d) => (
            <small key={d}>{Number(d.slice(8))}</small>
          ))}
        </div>
      </div>
    </section>
  )
}
