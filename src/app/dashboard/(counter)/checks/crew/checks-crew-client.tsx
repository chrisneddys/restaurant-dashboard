"use client"

import { shortDay } from "@/lib/counter/when"
import { shortStoreName } from "@/lib/checks/names"
import { useEffect, useId, useRef, useState, type ReactNode } from "react"
import { Section, useCounterTransition, usePageChrome, useSurfaceHref } from "@/components/counter"
import { IntentLink } from "@/components/counter/shell/intent-link"
import { personHref } from "@/lib/counter/links"
import {
  addCrewMember,
  emailCrewPin,
  setCrewActive,
  setCrewCanCount,
  syncStoreCrew,
  updateCrewMember,
  type ActionResult,
} from "@/lib/counter/actions/checks"
import type { SectionSources } from "@/lib/counter/adapters/types"
import type { CrewData, CrewRow, CrewSections } from "@/lib/counter/adapters/checks"
import { countTextBody, formatUsPhone, howToTextBody, pinTextBody, smsHref } from "@/lib/checks/text"
import { ChecksHead, StorePicker } from "../checks-head"
import { OutcomeLine, type Outcome } from "../checks-ui"
import { actMarks, Answer, MoreText, menuKeys, menuTrigger, useAct } from "@/components/counter/ui"

/**
 * Store checks — Crew & PINs. Crew come in from Harri with a PIN already
 * assigned; an owner can change a PIN, add someone by hand, switch someone
 * off, and email or text a PIN. PINs are hidden until asked for, one row at a
 * time. "Text" opens Messages on the owner's own phone with the PIN message
 * filled in; nothing is sent until they press send there.
 *
 * One open row per person with one button (text the PIN, or what is missing
 * first); everything else sits behind the row's ⋯ menu.
 */
export function ChecksCrewClient({ sections }: { sections: SectionSources<CrewSections> }) {
  usePageChrome({ leaf: "Crew & PINs" })
  const { pending } = useCounterTransition()
  return (
    <>
      <ChecksHead sub="Who can sign a check, and their PINs · owners only" />
      <Section bare title="Crew & PINs" data={sections.crew} pending={pending}>
        {(d) => <Crew key={d.store.id} data={d} />}
      </Section>
    </>
  )
}

function ago(iso: string | null): string {
  if (!iso) return "never"
  const min = Math.round((Date.now() - new Date(iso).getTime()) / 60_000)
  if (min < 60) return `${Math.max(1, min)} min ago`
  if (min < 48 * 60) return `${Math.round(min / 60)} hr ago`
  return `${Math.round(min / 1440)} days ago`
}

function useAction() {
  const { act, stateOf, busy } = useAct()
  const [outcome, setOutcome] = useState<Outcome>(null)
  /** `key` names the button, so only the tapped one shows working, then a tick. */
  const run = (fn: () => Promise<ActionResult>, after?: () => void, key = "run") =>
    act(key, async () => {
      const r = await fn()
      setOutcome(r.ok ? (r.message ? { ok: true, text: r.message } : null) : { ok: false, text: r.error })
      // No router.refresh(): every crew action revalidates the /dashboard/checks and /m/checks layouts.
      if (r.ok) after?.()
      return r
    })
  const marks = (key = "run") => actMarks(stateOf(key))
  return { busy, outcome, run, marks, setOutcome }
}

/** No way to send this person their PIN: no phone and no email. */
const unreachable = (c: CrewRow) => c.active && !c.phone && !c.email

function sayCrew(data: CrewData): ReactNode {
  const active = data.crew.filter((c) => c.active)
  const stuck = active.filter(unreachable)
  return (
    <>
      <b>
        {active.length} {active.length === 1 ? "person" : "people"} can sign in at {shortStoreName(data.store.name)}.
      </b>
      {stuck.length === 0
        ? null
        : stuck.length === 1
          ? ` ${stuck[0].name} has no phone or email, so there is no way to send a PIN.`
          : ` ${stuck.length} have no phone or email, so there is no way to send their PINs.`}
    </>
  )
}

const TOP = 8

function Crew({ data }: { data: CrewData }) {
  const { busy, outcome, run, marks } = useAction()
  const [showAll, setShowAll] = useState(false)
  const [adding, setAdding] = useState(false)
  const [everyone, setEveryone] = useState(false)
  // Whoever is missing something first, whoever is switched off last.
  const rank = (c: CrewRow) => (unreachable(c) ? 0 : c.active ? 1 : 2)
  const crew = [...data.crew].sort((a, b) => rank(a) - rank(b))
  const shown = everyone ? crew : crew.slice(0, TOP)

  return (
    <div className="crw">
      <div className="ck-spread">
        <StorePicker stores={data.stores} current={data.store.id} path="/dashboard/checks/crew" />
        <button type="button" className={adding ? "btn" : "btn btn--primary"} onClick={() => setAdding((v) => !v)}>
          {adding ? "Cancel" : "Add crew member"}
        </button>
      </div>
      {adding && <AddForm storeId={data.store.id} onDone={() => setAdding(false)} />}
      <Answer>{sayCrew(data)}</Answer>
      <div className="ck-spread">
        {/* The minutes can tick over between the server's render and the browser's. */}
        <span className="ck-meta" suppressHydrationWarning>
          <MoreText>
            {data.harriLinked ? `Harri roster from ${ago(data.harriSyncedAt)}` : "This store isn't linked to Harri"}
            {data.emailReady ? "" : ". PIN emails are off until the dashboard has an email sender, so text the PIN or read it here."}
          </MoreText>
        </span>
        <span className="ck-row">
          <OutcomeLine outcome={outcome} />
          <button {...marks()} type="button" className="btn" disabled={busy} onClick={() => run(() => syncStoreCrew({ storeId: data.store.id }))}>
            Sync from Harri
          </button>
          <button type="button" className="btn" onClick={() => setShowAll((v) => !v)}>
            {showAll ? "Hide all PINs" : "Show all PINs"}
          </button>
        </span>
      </div>
      {crew.length === 0 ? (
        <p className="ck-meta">Nobody here yet. Sync from Harri, or add someone by hand.</p>
      ) : (
        <ul className="crw-list">
          {shown.map((c) => (
            <CrewLine
              key={c.id}
              c={c}
              showAll={showAll}
              emailReady={data.emailReady}
              storeName={shortStoreName(data.store.name)}
              checkLink={data.checkLink}
            />
          ))}
        </ul>
      )}
      {crew.length > shown.length && (
        <button type="button" className="btn crw-all" onClick={() => setEveryone(true)}>
          Show all {crew.length}
        </button>
      )}
    </div>
  )
}

function initials(name: string): string {
  const parts = name.split(/\s+/).filter(Boolean)
  return (parts.slice(0, 2).map((p) => p[0]).join("") || "?").toUpperCase()
}

function CrewLine({
  c,
  showAll,
  emailReady,
  storeName,
  checkLink,
}: {
  c: CrewRow
  showAll: boolean
  emailReady: boolean
  storeName: string
  checkLink: string
}) {
  const href = useSurfaceHref()
  const [show, setShow] = useState(false)
  const [editing, setEditing] = useState(false)
  const { busy, outcome, run, marks } = useAction()
  const visible = show || showAll

  if (editing) {
    return (
      <li>
        <CrewForm
          initial={{ ...c, phone: c.phone ? formatUsPhone(c.phone) : "" }}
          submitLabel="Save"
          onCancel={() => setEditing(false)}
          onSubmit={(v) => updateCrewMember({ crewId: c.id, ...v })}
          onDone={() => setEditing(false)}
        />
      </li>
    )
  }

  const phone = c.phone
  const textPin =
    c.active && c.pin && phone ? smsHref(phone, pinTextBody({ firstName: c.firstName, storeName, pin: c.pin, link: checkLink })) : null
  const canEmail = Boolean(c.active && c.email && emailReady)
  const emailWord = c.pinEmailedAt ? "Email the PIN again" : "Email the PIN"
  const email = () => run(() => emailCrewPin({ crewId: c.id }), undefined, "email")
  const contact = [phone ? formatUsPhone(phone) : null, c.email].filter(Boolean).join(" · ")
  const emailed = !c.email
    ? c.source === "HARRI"
      ? "No email in Harri"
      : "No email"
    : c.pinEmailedAt
      ? `PIN emailed ${shortDay(new Date(c.pinEmailedAt))}`
      : "PIN not emailed"

  return (
    <li className={`crw-row${c.active ? "" : " crw-row--off"}`}>
      <span className="crw-av" aria-hidden>
        {initials(c.name)}
      </span>
      <div className="crw-who">
        <b>
          <IntentLink className="lk-name" href={href(personHref(c.id))}>
            {c.name}
          </IntentLink>
        </b>
        {contact ? <span>{contact}</span> : <span className={c.active ? "ck-tone-bad" : undefined}>No phone or email</span>}
      </div>
      <div className="crw-facts">
        <span>Last check: {c.lastCheck ?? "never"}</span>
        <span>
          {c.source === "HARRI" ? "From Harri" : "Added by you"} · {emailed}
          {c.active && c.canCount ? " · does inventory" : ""}
        </span>
      </div>
      <div className="crw-pin">
        {c.active && c.pin ? (
          <>
            <span className="ck-pin">{visible ? c.pin : "••••"}</span>
            {!showAll && (
              <button type="button" className="ck-link" onClick={() => setShow((v) => !v)} aria-label={`${show ? "Hide" : "Show"} ${c.name}'s PIN`}>
                {show ? "Hide" : "Show"}
              </button>
            )}
          </>
        ) : (
          <span className="ck-meta">{c.inactiveReason ?? "Off"} · PIN off</span>
        )}
      </div>
      <div className="crw-act">
        {!c.active ? (
          <button
            {...marks("active")}
            type="button"
            className="btn"
            disabled={busy}
            onClick={() => run(() => setCrewActive({ crewId: c.id, active: true }), undefined, "active")}
          >
            Turn on
          </button>
        ) : textPin ? (
          <a className="btn" href={textPin} title="Opens Messages with the PIN and link filled in. You press send.">
            Text PIN
          </a>
        ) : canEmail ? (
          <button {...marks("email")} type="button" className="btn" disabled={busy} onClick={email}>
            Email PIN
          </button>
        ) : (
          <button type="button" className="btn" onClick={() => setEditing(true)}>
            Add phone
          </button>
        )}
        <RowMenu label={`More for ${c.name}`}>
          {(item) => (
            <>
              {item("Edit", () => setEditing(true))}
              {canEmail && textPin ? item(emailWord, email) : null}
              {c.active && phone && checkLink
                ? item(
                    "Text how-to",
                    smsHref(phone, howToTextBody({ firstName: c.firstName, storeName, link: checkLink })),
                    "Opens Messages with a link to the how-to guide (it saves as a PDF) and the check link. No PIN in it.",
                  )
                : null}
              {c.active && c.pin
                ? item(
                    c.canCount ? "Stop inventory" : "Allow inventory",
                    () => run(() => setCrewCanCount({ crewId: c.id, canCount: !c.canCount }), undefined, "count"),
                    c.canCount ? "Their PIN stops opening inventory." : "Their PIN will open the inventory link.",
                  )
                : null}
              {c.active && c.pin && c.canCount && phone && checkLink
                ? item(
                    "Text inventory link",
                    smsHref(phone, countTextBody({ firstName: c.firstName, storeName, pin: c.pin, link: checkLink })),
                    "Opens Messages with the inventory link and their PIN filled in. You press send.",
                  )
                : null}
              {c.active ? item("Turn off", () => run(() => setCrewActive({ crewId: c.id, active: false }), undefined, "active"), "Their PIN stops working.", true) : null}
            </>
          )}
        </RowMenu>
      </div>
      {outcome && (
        <div className="crw-said">
          <OutcomeLine outcome={outcome} />
        </div>
      )}
    </li>
  )
}

/** One menu line: a link (it opens Messages) or a press. */
type MenuItem = (label: string, does: string | (() => void), title?: string, danger?: boolean) => ReactNode

/** The ⋯ at the end of a row. Same menu keys and look as Admin › People. */
function RowMenu({ label, children }: { label: string; children: (item: MenuItem) => ReactNode }) {
  const [open, setOpen] = useState(false)
  const menuId = useId()
  const triggerId = useId()
  const wrap = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const away = (e: MouseEvent) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener("mousedown", away)
    return () => document.removeEventListener("mousedown", away)
  }, [open])
  const shut = () => {
    document.getElementById(triggerId)?.focus()
    setOpen(false)
  }
  const item: MenuItem = (words, does, title, danger) =>
    typeof does === "string" ? (
      <a role="menuitem" tabIndex={-1} href={does} title={title} onClick={shut}>
        {words}
      </a>
    ) : (
      <button
        type="button"
        role="menuitem"
        tabIndex={-1}
        title={title}
        className={danger ? "is-danger" : undefined}
        onClick={() => {
          shut()
          does()
        }}
      >
        {words}
      </button>
    )
  return (
    <div className="crw-menuwrap" ref={wrap}>
      <button type="button" id={triggerId} className="pp-kebab" aria-label={label} aria-controls={menuId} {...menuTrigger({ open, setOpen, menuId })}>
        ⋯
      </button>
      {open && (
        <div id={menuId} className="pp-menu crw-menu" role="menu" aria-label={label} onKeyDown={(e) => menuKeys(e, { close: () => setOpen(false), triggerId })}>
          {children(item)}
        </div>
      )}
    </div>
  )
}

type CrewValues = { firstName: string; lastName: string; email: string; phone: string; pin: string }

function AddForm({ storeId, onDone }: { storeId: string; onDone: () => void }) {
  return (
    <CrewForm
      initial={{ firstName: "", lastName: "", email: "", phone: "", pin: "" }}
      submitLabel="Add"
      pinHint="Leave empty to pick one"
      onCancel={onDone}
      onSubmit={(v) => addCrewMember({ storeId, ...v })}
      onDone={onDone}
    />
  )
}

function CrewForm({
  initial,
  submitLabel,
  pinHint,
  onSubmit,
  onCancel,
  onDone,
}: {
  initial: { firstName: string; lastName: string; email: string; phone: string; pin: string | null }
  submitLabel: string
  pinHint?: string
  onSubmit: (v: CrewValues) => Promise<ActionResult>
  onCancel: () => void
  onDone: () => void
}) {
  const [v, setV] = useState<CrewValues>({
    firstName: initial.firstName,
    lastName: initial.lastName,
    email: initial.email,
    phone: initial.phone,
    pin: initial.pin ?? "",
  })
  const { busy, outcome, run, marks } = useAction()
  const set = (k: keyof CrewValues) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setV((x) => ({ ...x, [k]: k === "pin" ? e.target.value.replace(/\D/g, "").slice(0, 4) : e.target.value }))
  return (
    <form
      className="ck-crewform"
      onSubmit={(e) => {
        e.preventDefault()
        run(() => onSubmit(v), onDone)
      }}
    >
      <label className="ck-field">
        <span className="ck-mono">First name</span>
        <input className="ck-input" value={v.firstName} onChange={set("firstName")} required autoFocus />
      </label>
      <label className="ck-field">
        <span className="ck-mono">Last name</span>
        <input className="ck-input" value={v.lastName} onChange={set("lastName")} />
      </label>
      <label className="ck-field">
        <span className="ck-mono">Email</span>
        <input className="ck-input" type="email" value={v.email} onChange={set("email")} />
      </label>
      <label className="ck-field">
        <span className="ck-mono">Mobile</span>
        <input className="ck-input" type="tel" inputMode="tel" autoComplete="off" value={v.phone} onChange={set("phone")} />
      </label>
      <label className="ck-field">
        <span className="ck-mono">PIN{pinHint ? ` · ${pinHint}` : ""}</span>
        <input className="ck-input ck-pin" inputMode="numeric" pattern="\d{4}" value={v.pin} onChange={set("pin")} />
      </label>
      <span className="ck-row">
        <button {...marks()} type="submit" className="btn btn--primary" disabled={busy}>
          {submitLabel}
        </button>
        <button type="button" className="btn btn--quiet" onClick={onCancel}>
          Cancel
        </button>
        <OutcomeLine outcome={outcome} />
      </span>
    </form>
  )
}
