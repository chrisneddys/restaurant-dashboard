"use client"

import { useId, useState, type FormEvent } from "react"
import { Button, ButtonRow, Status, useAct } from "@/components/counter/ui"
import { Note } from "@/components/counter"
import { deleteServiceKey, saveServiceKey, saveVercelCpuFigure } from "@/lib/counter/actions/usage"
import type { UsageCpuCheck, UsageKey, UsageServices } from "@/lib/counter/adapters/monitoring-usage"

/**
 * The two things a developer types on the Usage page: key end dates, and
 * Vercel's own CPU figure for the month. The server actions check the role
 * and every field again; the forms only make typing easy. A save revalidates
 * the page, so nothing here refreshes by hand.
 */

/** The app's CPU measure beside Vercel's dashboard figure, with a field to type Vercel's in. */
export function CpuCheck({ check, canEdit }: { check: UsageCpuCheck; canEdit: boolean }) {
  const id = useId()
  const [hours, setHours] = useState("")
  const [minutes, setMinutes] = useState("")
  const { act, stateOf, error } = useAct()
  const submit = (e: FormEvent) => {
    e.preventDefault()
    act("cpu", () => saveVercelCpuFigure({ hours, minutes }), {
      done: "Saved",
      onDone: () => {
        setHours("")
        setMinutes("")
      },
    })
  }
  return (
    <div className="us-cpu">
      <dl className="us-cpu__pair">
        <div>
          <dt>Measured by the app</dt>
          <dd>{check.app}</dd>
        </div>
        <div>
          <dt>Vercel&rsquo;s own dashboard</dt>
          <dd>{check.vercel ?? "Not typed in yet"}</dd>
        </div>
      </dl>
      <Note>{check.gap}</Note>
      {canEdit ? (
        <form className="us-form" onSubmit={submit} aria-labelledby={`${id}-h`}>
          <p className="us-form__h" id={`${id}-h`}>
            Type in Vercel&rsquo;s figure for function CPU time this month
          </p>
          <div className="us-form__row">
            <span className="us-field">
              <label htmlFor={`${id}-hours`}>Hours</label>
              <input id={`${id}-hours`} name="hours" type="text" inputMode="numeric" pattern="\d*" autoComplete="off" value={hours} onChange={(e) => setHours(e.target.value)} />
            </span>
            <span className="us-field">
              <label htmlFor={`${id}-min`}>Minutes</label>
              <input id={`${id}-min`} name="minutes" type="text" inputMode="numeric" pattern="\d*" autoComplete="off" value={minutes} onChange={(e) => setMinutes(e.target.value)} />
            </span>
            <Button type="submit" variant="primary" state={stateOf("cpu")} doneLabel="Saved">
              Save Vercel&rsquo;s figure
            </Button>
          </div>
          {error ? (
            <Note live tone="bad">
              {error === "network" ? "That didn't save. Check the connection and try again" : error}
            </Note>
          ) : null}
        </form>
      ) : null}
    </div>
  )
}

type Draft = { id: string | null; service: string; label: string; endsAt: string; note: string }
const EMPTY: Draft = { id: null, service: "", label: "", endsAt: "", note: "" }

/** Every key end date, soonest first, with a form to add one or change one. */
export function KeyDates({ services, canEdit }: { services: UsageServices; canEdit: boolean }) {
  const id = useId()
  const [all, setAll] = useState(false)
  const [draft, setDraft] = useState<Draft | null>(null)
  const { act, stateOf, error, busy } = useAct()
  const shown = all ? services.keys : services.keys.slice(0, services.keysFirst)
  const set = (k: keyof Draft) => (e: { target: { value: string } }) => setDraft((d) => (d ? { ...d, [k]: e.target.value } : d))
  const edit = (k: UsageKey) => setDraft({ id: k.id, service: k.service, label: k.label, endsAt: k.endsAt, note: k.note })
  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (!draft) return
    act("save", () => saveServiceKey(draft), { done: "Saved", onDone: () => setDraft(null) })
  }

  return (
    <div className="us-keys">
      {services.keys.length === 0 ? (
        <Note>No key end dates yet. Add one for each key or token that stops working on a date.</Note>
      ) : (
        <ul className="us-keys__list">
          {shown.map((k) => (
            <li key={k.id}>
              <span className="us-keys__what">
                <b>{k.label}</b>
                <span>
                  {k.serviceName} · {k.when}
                  {k.note ? ` · ${k.note}` : ""}
                </span>
              </span>
              <Status tone={k.tone}>{k.statusWord}</Status>
              {canEdit ? (
                <span className="us-keys__act">
                  <Button variant="quiet" onClick={() => edit(k)} disabled={busy} aria-label={`Change ${k.label}, ${k.serviceName}`}>
                    Change
                  </Button>
                  <Button
                    variant="quiet"
                    state={stateOf(`del-${k.id}`)}
                    disabled={busy}
                    aria-label={`Remove ${k.label}, ${k.serviceName}`}
                    onClick={() => act(`del-${k.id}`, () => deleteServiceKey(k.id), { done: "Removed" })}
                  >
                    Remove
                  </Button>
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {services.keys.length > services.keysFirst ? (
        <Button onClick={() => setAll((v) => !v)}>{all ? "Show fewer" : `Show all ${services.keys.length}`}</Button>
      ) : null}

      {canEdit && draft === null ? (
        <ButtonRow>
          <Button onClick={() => setDraft(EMPTY)}>Add a key end date</Button>
        </ButtonRow>
      ) : null}
      {canEdit && draft !== null ? (
        <form className="us-form" onSubmit={submit} aria-labelledby={`${id}-h`}>
          <p className="us-form__h" id={`${id}-h`}>
            {draft.id ? `Change ${draft.label || "this key"}` : "Add a key end date"}
          </p>
          <span className="us-field">
            <label htmlFor={`${id}-svc`}>Service</label>
            <select id={`${id}-svc`} name="service" required value={draft.service} onChange={set("service")}>
              <option value="">Pick one</option>
              {services.serviceOptions.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
            </select>
          </span>
          <span className="us-field">
            <label htmlFor={`${id}-label`}>Which key</label>
            <input id={`${id}-label`} name="label" type="text" required maxLength={60} autoComplete="off" aria-describedby={`${id}-label-h`} value={draft.label} onChange={set("label")} />
            <small id={`${id}-label-h`}>A name, not the key itself: &ldquo;Sign-in secret&rdquo;, &ldquo;Deploy token&rdquo;.</small>
          </span>
          <span className="us-field">
            <label htmlFor={`${id}-ends`}>Ends on</label>
            <input id={`${id}-ends`} name="endsAt" type="date" aria-describedby={`${id}-ends-h`} value={draft.endsAt} onChange={set("endsAt")} />
            <small id={`${id}-ends-h`}>Leave empty for a key that never ends, and say so in the note.</small>
          </span>
          <span className="us-field">
            <label htmlFor={`${id}-note`}>Note</label>
            <input id={`${id}-note`} name="note" type="text" maxLength={200} autoComplete="off" value={draft.note} onChange={set("note")} />
          </span>
          <ButtonRow>
            <Button type="submit" variant="primary" state={stateOf("save")} doneLabel="Saved">
              {draft.id ? "Save the change" : "Add it"}
            </Button>
            <Button variant="quiet" onClick={() => setDraft(null)}>
              Cancel
            </Button>
          </ButtonRow>
        </form>
      ) : null}
      {error ? (
        <Note live tone="bad">
          {error === "network" ? "That didn't save. Check the connection and try again" : error}
        </Note>
      ) : null}
    </div>
  )
}
