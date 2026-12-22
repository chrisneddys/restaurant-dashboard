"use client"

import { useRef, useState, type ReactNode } from "react"
import { useRouter } from "next/navigation"
import { Section, useSurfaceHref } from "@/components/counter"
import { Button, ButtonRow, useAct } from "@/components/counter/ui"
import type { SectionSources } from "@/lib/counter/adapters/types"
import type { WriteUpFormData, WriteUpFormSections } from "@/lib/counter/adapters/write-ups"
import { readPersonRecord, saveWriteUp } from "@/lib/counter/actions/write-ups"
import { dayLabel } from "@/lib/checks/time"
import { shrinkPhoto } from "@/lib/checks/shrink-photo"
import { writeUpHref } from "@/lib/counter/links"
import { writeUpPhotoUrl } from "@/lib/counter/write-up-photo"
import { reasonLabel, WRITE_UP_REASONS, WRITE_UP_STEPS, type WriteUpReason, type WriteUpStep } from "@/lib/counter/write-ups"
import { Capped, MoneyPage, OpenRow, OpenRows } from "@/app/dashboard/(counter)/money-ui"
import { Block, Chip, RecordHead } from "@/app/dashboard/(counter)/record-ui"
import { StepEnd } from "../write-ups-client"

export function WriteUpFormClient({ sections, editing }: { sections: SectionSources<WriteUpFormSections>; editing: boolean }) {
  return (
    <MoneyPage>
      <RecordHead title={editing ? "Change this write-up" : "Write someone up"} sub="Only owners can see write-ups" />
      <Section bare title="The write-up" data={sections.form}>
        {(d) => <Form key={d.editing?.id ?? "new"} d={d} />}
      </Section>
    </MoneyPage>
  )
}

function Form({ d }: { d: WriteUpFormData }) {
  const router = useRouter()
  const href = useSurfaceHref()
  const { act, stateOf, busy, error } = useAct()
  const was = d.editing
  const [who, setWho] = useState(d.personId ?? "")
  const [record, setRecord] = useState(d.record)
  const [day, setDay] = useState(was?.day ?? d.today)
  const [reason, setReason] = useState(was?.reason ?? "")
  const [details, setDetails] = useState(was?.details ?? "")
  // The step follows the person's record until someone picks one by hand.
  const [picked, setPicked] = useState<string | null>(was?.step ?? null)
  const [attached, setAttached] = useState<string[]>(() => was?.attachments.map((a) => a.id) ?? [])
  const [photo, setPhoto] = useState<string | null>(was?.photoKey ?? null)
  const [photoState, setPhotoState] = useState<{ busy: boolean; error: string }>({ busy: false, error: "" })
  const [knownError, setKnownError] = useState("")
  const asked = useRef(who)
  const file = useRef<HTMLInputElement>(null)
  const step = picked ?? record?.next ?? "verbal"

  const pickPerson = async (id: string) => {
    setWho(id)
    setRecord(null)
    setAttached([])
    setKnownError("")
    asked.current = id
    if (!id) return
    const res = await readPersonRecord(id).catch(() => null)
    // Someone else was picked while this was on its way.
    if (asked.current !== id) return
    if (res?.ok) setRecord(res.record)
    else setKnownError(res?.error ?? "No connection, so their record didn't load. You can still save.")
  }

  const addPhoto = async (f: File) => {
    setPhotoState({ busy: true, error: "" })
    try {
      const body = new FormData()
      body.append("photo", await shrinkPhoto(f), "photo.jpg")
      const res = await fetch("/api/write-ups/photo", { method: "POST", body })
      const out = (await res.json().catch(() => ({}))) as { key?: string; error?: string }
      if (res.ok && out.key) setPhoto(out.key)
      setPhotoState({ busy: false, error: res.ok && out.key ? "" : (out.error ?? "That photo didn't upload. Try again.") })
    } catch {
      setPhotoState({ busy: false, error: "No connection. Try again." })
    }
  }

  // Stays set while the write-up opens, so a second tap can't save it twice.
  const [saved, setSaved] = useState(false)
  const save = (key: "sign" | "later") =>
    act(key, async () => {
      const res = await saveWriteUp({
        id: was?.id ?? null,
        crewMemberId: who,
        day,
        reason: reason as WriteUpReason,
        details,
        step: step as WriteUpStep,
        photoKey: photo,
        attachmentIds: attached,
      })
      if (res.ok) {
        setSaved(true)
        router.push(href(`${writeUpHref(res.id)}${key === "sign" ? "?sign=1" : ""}`))
      }
      return res
    })

  const known = record?.known ?? []
  // Something attached earlier can be older than what the list looks back to.
  const kept = (was?.attachments ?? []).filter((a) => !known.some((k) => k.id === a.id))
  const attachable = [...kept, ...known]

  return (
    <div className="lk-two">
      <form className="lk-form" onSubmit={(e) => { e.preventDefault(); save("sign") }}>
        <div className="lk-pair">
          <Field label="Who" id="wu-who">
            <select id="wu-who" className="lk-input" value={who} onChange={(e) => void pickPerson(e.target.value)} required>
              <option value="">Pick a person</option>
              {d.people.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}, {p.store}
                  {p.active ? "" : " (not active)"}
                </option>
              ))}
            </select>
          </Field>
          <Field label="When it happened" id="wu-day">
            <input id="wu-day" className="lk-input" type="date" max={d.today} value={day} onChange={(e) => setDay(e.target.value)} required />
          </Field>
        </div>
        <fieldset className="lk-field">
          <legend>What for</legend>
          <div className="lk-chips">
            {WRITE_UP_REASONS.map((r) => (
              <Chip key={r.id} on={reason === r.id} onClick={() => setReason(r.id)}>
                {r.label}
              </Chip>
            ))}
          </div>
        </fieldset>
        <Field label="What happened" id="wu-details">
          <textarea id="wu-details" className="lk-input" value={details} maxLength={4000} onChange={(e) => setDetails(e.target.value)} placeholder="What you saw, and what you told them." required />
        </Field>
        <fieldset className="lk-field">
          <legend>Step</legend>
          <div className="lk-chips">
            {WRITE_UP_STEPS.map((s) => (
              <Chip key={s.id} on={step === s.id} onClick={() => setPicked(s.id)}>
                {s.label}
              </Chip>
            ))}
          </div>
          {record ? <p className="lk-note">{record.advice}</p> : null}
        </fieldset>
        {photo ? <img className="lk-photo" src={writeUpPhotoUrl(photo)} alt="The photo on this write-up" /> : null}
        <input ref={file} type="file" accept="image/*" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void addPhoto(f) }} />
        {photoState.error ? <p className="lk-err" role="alert">{photoState.error}</p> : null}
        {error ? <p className="lk-err" role="alert">{error === "network" ? "No connection, so it didn't save. Try again." : error}</p> : null}
        <ButtonRow>
          <Button type="submit" variant="primary" state={stateOf("sign")} disabled={busy || saved || photoState.busy}>
            Save and get a signature
          </Button>
          <Button state={stateOf("later")} disabled={busy || saved || photoState.busy} onClick={() => save("later")}>
            Save, sign later
          </Button>
          <Button variant="quiet" state={photoState.busy ? "busy" : undefined} onClick={() => (photo ? setPhoto(null) : file.current?.click())}>
            {photo ? "Remove the photo" : "Add a photo"}
          </Button>
        </ButtonRow>
      </form>
      <div className="lk-col">
        <Block title="What the app already knows" note={attachable.length > 0 ? "tap to attach" : undefined}>
          {knownError ? <p className="lk-err" role="alert">{knownError}</p> : null}
          {!who ? <p className="lk-note">Pick a person to see missed clock-outs and missed tasks from the last three weeks.</p> : null}
          {who && !record && !knownError ? <p className="lk-note" role="status">Looking…</p> : null}
          {record && attachable.length === 0 ? <p className="lk-note">Nothing flagged in the last three weeks.</p> : null}
          {attachable.length > 0 ? (
            <Capped rows={attachable} cap={5} noun="records">
              {(shown) => (
                <OpenRows label="Attach">
                  {shown.map((k) => {
                    const on = attached.includes(k.id)
                    return (
                      <OpenRow
                        key={k.id}
                        title={k.label}
                        sub={k.sub}
                        end={on ? <b>✓ Attached</b> : "Attach"}
                        onClick={() => setAttached((a) => (on ? a.filter((x) => x !== k.id) : [...a, k.id]))}
                      />
                    )
                  })}
                </OpenRows>
              )}
            </Capped>
          ) : null}
        </Block>
        {record && record.writeUps.length > 0 ? (
          <Block title={`${record.first}’s write-ups`} note={String(record.writeUps.length)}>
            <Capped rows={record.writeUps} cap={5} noun="write-ups">
              {(shown) => (
                <OpenRows label="Their record">
                  {shown.map((w) => (
                    <OpenRow key={w.id} title={reasonLabel(w.reason)} sub={`${dayLabel(w.day)}, ${w.store}`} end={<StepEnd row={w} />} href={href(writeUpHref(w.id))} />
                  ))}
                </OpenRows>
              )}
            </Capped>
          </Block>
        ) : null}
      </div>
    </div>
  )
}

function Field({ label, id, children }: { label: string; id: string; children: ReactNode }) {
  return (
    <div className="lk-field">
      <label htmlFor={id}>{label}</label>
      {children}
    </div>
  )
}
