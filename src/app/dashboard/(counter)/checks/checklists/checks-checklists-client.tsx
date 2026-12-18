"use client"

import { useState } from "react"
import { Section, useCounterTransition, usePageChrome } from "@/components/counter"
import { copyChecklistToOtherStores, removeChecklistSection, saveChecklist } from "@/lib/counter/actions/checks"
import type { SectionSources } from "@/lib/counter/adapters/types"
import type {
  ChecklistsData,
  ChecklistsSections,
  EditorItem,
  EditorSection,
  EditorTemplate,
} from "@/lib/counter/adapters/checks"
import { MAX_HELP_PHOTOS, ownerHelpPhotoUrl } from "@/lib/checks/help"
import { shrinkPhoto } from "@/lib/checks/shrink-photo"
import { ChecksHead, OutcomeLine, StorePicker, type Outcome } from "../checks-ui"
import { useLeaveGuard } from "@/components/counter/keep/use-leave-guard"
import { actMarks, Grip, useAct, useDragReorder } from "@/components/counter/ui"

/**
 * Store checks — Checklists. One store and one check at a time: the window
 * (crew can see it from, Submit opens, when it closes itself, per night if
 * the close moves), then each section's tasks in English and Spanish side by side, each
 * with its own photo switch and how-to (reference photos and steps crew can
 * open from the task). A missing Spanish line shows crew the English one.
 */
export function ChecksChecklistsClient({ sections }: { sections: SectionSources<ChecklistsSections> }) {
  usePageChrome({ leaf: "Checklists" })
  const { pending } = useCounterTransition()
  return (
    <>
      <ChecksHead sub="What crew see, and when" />
      <Section title="Checklists" meta={(d) => d.store.name} data={sections.checklists} pending={pending} pad={false}>
        {(d) => <Editor key={d.store.id} data={d} />}
      </Section>
    </>
  )
}

const pad2 = (n: number) => String(n).padStart(2, "0")
const toTime = (min: number) => `${pad2(Math.floor((min % 1440) / 60))}:${pad2(min % 60)}`
const fromTime = (v: string) => {
  const [h, m] = v.split(":").map(Number)
  return Number.isFinite(h) && Number.isFinite(m) ? h * 60 + m : 0
}
/** A due clock time is the first one after the open time, past midnight if need be. */
const afterOpen = (clock: number, opens: number) => {
  const d = clock + (opens >= 1440 ? 1440 : 0)
  return d <= opens ? d + 1440 : d
}
/** The same, but the open time itself is allowed (Submit may open with the list). */
const atOrAfter = (clock: number, ref: number) => {
  const d = clock + (ref >= 1440 ? 1440 : 0)
  return d < ref ? d + 1440 : d
}
const isNew = (id: string) => id.startsWith("new-")
/** Monday first, with each day's index into `dueByWeekday` (Sunday = 0). */
const WEEK: Array<[string, number]> = [["Mon", 1], ["Tue", 2], ["Wed", 3], ["Thu", 4], ["Fri", 5], ["Sat", 6], ["Sun", 0]]
const label12 = (min: number) => {
  const m = ((min % 1440) + 1440) % 1440
  const h = Math.floor(m / 60)
  return `${h % 12 === 0 ? 12 : h % 12}${m % 60 ? `:${pad2(m % 60)}` : ""} ${h < 12 ? "am" : "pm"}`
}

/**
 * Swaps temporary ids for the ones the server gave, matched through the list
 * as it was sent (by position there), then applied by id to the draft as it
 * is now, so a keystroke made while saving isn't lost.
 */
function withSavedIds(
  now: EditorTemplate,
  sent: EditorTemplate,
  saved: Array<{ id: string; items: string[] }>,
): EditorTemplate {
  const ids = new Map<string, string>()
  sent.sections.forEach((s, si) => {
    if (saved[si]) ids.set(s.id, saved[si].id)
    s.items.forEach((i, ii) => {
      const id = saved[si]?.items[ii]
      if (id) ids.set(i.id, id)
    })
  })
  return {
    ...now,
    sections: now.sections.map((s) => ({
      ...s,
      id: ids.get(s.id) ?? s.id,
      items: s.items.map((i) => ({ ...i, id: ids.get(i.id) ?? i.id })),
    })),
  }
}

let tmpId = 0
const newId = () => `new-${++tmpId}`

function Editor({ data }: { data: ChecklistsData }) {
  const [kind, setKind] = useState(data.templates[0]?.kind ?? "MORNING")
  const [drafts, setDrafts] = useState<Record<string, EditorTemplate>>(() =>
    Object.fromEntries(data.templates.map((t) => [t.kind, structuredClone(t)])),
  )
  const [dirty, setDirty] = useState<Record<string, boolean>>({})
  // Ask before leaving with list edits not saved.
  useLeaveGuard(Object.values(dirty).some(Boolean))
  const [outcome, setOutcome] = useState<Outcome>(null)
  const { act, stateOf, busy } = useAct()
  const reorder = useDragReorder()
  // The task whose how-to panel is open, one at a time.
  const [helpFor, setHelpFor] = useState<string | null>(null)
  // The section waiting on "Yes, remove", one at a time.
  const [removing, setRemoving] = useState<string | null>(null)
  const t = drafts[kind]

  const update = (fn: (t: EditorTemplate) => void) => {
    setDrafts((d) => {
      const next = structuredClone(d[kind])
      fn(next)
      return { ...d, [kind]: next }
    })
    setDirty((d) => ({ ...d, [kind]: true }))
    setOutcome(null)
  }
  const updateSection = (si: number, fn: (s: EditorSection) => void) => update((t) => fn(t.sections[si]))
  /**
   * One task, found by id in the latest draft of the check it belongs to. A
   * how-to photo can finish uploading after the owner reordered, removed or
   * switched check, so it never writes by position; a task gone by then is skipped.
   */
  const updateItem = (k: string, id: string, fn: (i: EditorItem) => void) => {
    setDrafts((d) => {
      if (!d[k]?.sections.some((s) => s.items.some((i) => i.id === id))) return d
      const next = structuredClone(d[k])
      for (const s of next.sections) for (const i of s.items) if (i.id === id) fn(i)
      return { ...d, [k]: next }
    })
    setDirty((d) => ({ ...d, [k]: true }))
    setOutcome(null)
  }

  if (!t) return <p className="ck-meta" style={{ padding: 16 }}>No checks set up for this store.</p>

  /** Saves the list as shown; with `without`, minus that section (Remove section with other edits pending). */
  const save = (without?: string) =>
    act(without ? "remove" : "save", async () => {
      const sent = { ...t, sections: t.sections.filter((s) => s.id !== without) }
      const r = await saveChecklist({
        storeId: data.store.id,
        kind: t.kind as "MORNING" | "EVENING",
        opensAtMin: t.opensAtMin,
        submitFromMin: t.submitFromMin,
        dueAtMin: t.dueAtMin,
        dueByWeekday: t.dueByWeekday,
        graceMin: 0,
        enabled: t.enabled,
        thanksgivingOff: t.thanksgivingOff,
        thanksgivingOpensMin: t.thanksgivingOpensMin,
        thanksgivingDueMin: t.thanksgivingDueMin,
        sections: sent.sections.map((s) => ({
          id: isNew(s.id) ? undefined : s.id,
          nameEn: s.nameEn,
          nameEs: s.nameEs,
          enabled: s.enabled,
          items: s.items.map((i) => ({
            id: isNew(i.id) ? undefined : i.id,
            en: i.en,
            es: i.es,
            photoRequired: i.photoRequired,
            helpEn: i.helpEn,
            helpEs: i.helpEs,
            helpPhotos: i.helpPhotos,
            helpTicks: i.helpTicks,
          })),
        })),
      })
      if (r.ok) {
        // New sections and tasks take their saved ids, so a later Remove
        // section or Save finds them on the server instead of making copies.
        if ("saved" in r) {
          setDrafts((d) => {
            const now = without ? { ...d[kind], sections: d[kind].sections.filter((s) => s.id !== without) } : d[kind]
            return { ...d, [kind]: withSavedIds(now, sent, r.saved) }
          })
        }
        setDirty((d) => ({ ...d, [kind]: false }))
        setOutcome({ ok: true, text: without ? "Section removed. Your other changes are saved too." : (r.message ?? "Saved.") })
        // saveChecklist revalidates /checks; no router.refresh() needed.
      } else setOutcome({ ok: false, text: r.error })
      return r
    })

  /**
   * Remove section saves on its own: a saved section is deleted on the server
   * there and then, one never saved just leaves the draft. Any other unsaved
   * edits stay in the draft, still waiting on Save.
   */
  const dropSection = (k: string, id: string) =>
    setDrafts((d) => (d[k] ? { ...d, [k]: { ...d[k], sections: d[k].sections.filter((s) => s.id !== id) } } : d))
  const removeSection = (id: string) => {
    setRemoving(null)
    if (isNew(id)) {
      dropSection(kind, id)
      return
    }
    const k = kind
    // With other edits not saved yet, the server's copy isn't what the owner
    // sees, so the list is saved as shown, without the section.
    if (dirty[k]) {
      save(id)
      return
    }
    act("remove", async () => {
      const r = await removeChecklistSection({ storeId: data.store.id, kind: k, sectionId: id })
      if (r.ok) {
        dropSection(k, id)
        setOutcome({ ok: true, text: r.message ?? "Section removed." })
      } else setOutcome({ ok: false, text: r.error })
      return r
    })
  }

  const copy = () =>
    act("copy", async () => {
      if (dirty[kind]) {
        setOutcome({ ok: false, text: "Save this checklist first, then copy it." })
        return { ok: false, error: "unsaved" }
      }
      const r = await copyChecklistToOtherStores({ storeId: data.store.id, kind: t.kind })
      setOutcome(r.ok ? { ok: true, text: r.message ?? "Copied." } : { ok: false, text: r.error })
      return r
    })

  const span = 24 * 60
  const left = (min: number) => `${Math.min(100, Math.max(0, (min / (span + 6 * 60)) * 100))}%`

  return (
    <div style={{ display: "grid", gap: 14, padding: 14 }}>
      <div className="ck-spread">
        <StorePicker stores={data.stores} current={data.store.id} path="/dashboard/checks/checklists" />
        {/* On a phone this row sticks to the bottom, so Save is never a scroll away. */}
        <div className="ck-row ck-edbar">
          <OutcomeLine outcome={outcome} />
          <button {...actMarks(stateOf("copy"))} type="button" className="btn" onClick={copy} disabled={busy}>
            Copy to other stores
          </button>
          <button {...actMarks(stateOf("save"))} type="button" className="btn btn--primary" onClick={() => save()} disabled={busy || !dirty[kind]}>
            {dirty[kind] ? "Save changes" : "Saved"}
          </button>
        </div>
      </div>
      <div className="ck-ed">
        <div className="sec ck-cklist" role="group" aria-label="Check">
          {data.templates.map((x) => {
            const d = drafts[x.kind]
            const items = d.sections.reduce((n, s) => n + (s.enabled ? s.items.length : 0), 0)
            const off = d.sections.filter((s) => !s.enabled).length
            return (
              <button key={x.kind} type="button" aria-pressed={kind === x.kind} onClick={() => {
                setKind(x.kind)
                setRemoving(null)
              }}>
                <b>
                  {x.label}
                  {dirty[x.kind] ? " •" : ""}
                </b>
                <span className="ck-meta">
                  {d.enabled
                    ? `Submit ${label12(d.submitFromMin)} – ${label12(d.dueAtMin)} · ${items} task${items === 1 ? "" : "s"} · ${photoCount(d)} photo${photoCount(d) === 1 ? "" : "s"}${off ? ` · ${off} section${off === 1 ? "" : "s"} off` : ""}`
                    : "Switched off"}
                </span>
              </button>
            )
          })}
        </div>
        <div className="sec">
          <div className="ck-esect ck-checkswitch">
            <div className="ck-row" style={{ gap: 10 }}>
              <button
                type="button"
                role="switch"
                className="ck-phototag ck-secswitch"
                aria-checked={t.enabled}
                aria-label={`${t.label} at ${data.store.name}: ${t.enabled ? "on" : "off"}`}
                onClick={() => update((t) => void (t.enabled = !t.enabled))}
              >
                <i aria-hidden />
                {t.enabled ? "On" : "Off"}
              </button>
              <b>
                {t.label} at {data.store.name}
              </b>
            </div>
            <p className="ck-meta ck-secoff">
              {t.enabled
                ? `Crew at ${data.store.name} do the ${t.label} check. Switch it off to stop it at this store only; other stores and the other check keep running.`
                : `Off at ${data.store.name}. Crew can't start it and it never counts as missed or late. The list below stays saved: switch it on to bring it back as it is.`}
            </p>
          </div>
          <div className="ck-win">
            <label className="ck-field">
              <span className="ck-mono">Crew can see it from</span>
              <input
                className="ck-input"
                type="time"
                value={toTime(t.opensAtMin)}
                onChange={(e) =>
                  update((t) => {
                    const o = fromTime(e.target.value) + (t.opensAtMin >= 1440 ? 1440 : 0)
                    t.opensAtMin = o
                    t.submitFromMin = atOrAfter(t.submitFromMin % 1440, o)
                    t.dueAtMin = afterOpen(t.dueAtMin % 1440, t.submitFromMin)
                    t.dueByWeekday = t.dueByWeekday.map((d) => afterOpen(d % 1440, t.submitFromMin))
                  })
                }
              />
            </label>
            <label className="ck-field">
              <span className="ck-mono">Submit opens</span>
              <input
                className="ck-input"
                type="time"
                value={toTime(t.submitFromMin)}
                onChange={(e) =>
                  update((t) => {
                    t.submitFromMin = atOrAfter(fromTime(e.target.value), t.opensAtMin)
                    t.dueAtMin = afterOpen(t.dueAtMin % 1440, t.submitFromMin)
                    t.dueByWeekday = t.dueByWeekday.map((d) => afterOpen(d % 1440, t.submitFromMin))
                  })
                }
              />
            </label>
            <label className="ck-field">
              <span className="ck-mono">Closes itself at</span>
              <input
                className="ck-input"
                type="time"
                value={toTime(t.dueAtMin)}
                onChange={(e) =>
                  update((t) => {
                    const d = afterOpen(fromTime(e.target.value), t.submitFromMin)
                    // Nights that followed the usual time keep following it.
                    t.dueByWeekday = t.dueByWeekday.map((x) => (x === t.dueAtMin ? d : x))
                    t.dueAtMin = d
                  })
                }
              />
            </label>
            <div className="ck-field">
              <span className="ck-mono">
                LA time{t.dueAtMin >= 1440 ? " · closes after midnight, counts for the day it opened" : ""}
              </span>
              <div
                className="ck-timeline"
                aria-label={`Crew see it from ${label12(t.opensAtMin)}, submit ${label12(t.submitFromMin)} to ${label12(t.dueAtMin)}`}
              >
                <i className="g" style={{ left: left(t.opensAtMin), width: `calc(${left(t.submitFromMin)} - ${left(t.opensAtMin)})` }} />
                <i className="w" style={{ left: left(t.submitFromMin), width: `calc(${left(t.dueAtMin)} - ${left(t.submitFromMin)})` }} />
                <span style={{ left: left(t.opensAtMin) }}>{label12(t.opensAtMin)}</span>
                {/* One label for the submit window, centred on it: two at its
                    ends ran into each other on a one-hour window. */}
                <span className="span-w" style={{ left: `calc((${left(t.submitFromMin)} + ${left(t.dueAtMin)}) / 2)` }}>
                  {label12(t.submitFromMin)} – {label12(t.dueAtMin)}
                </span>
              </div>
            </div>
          </div>
          <div className="ck-esect">
            <label className="ck-check">
              <input
                type="checkbox"
                checked={t.opensAtMin >= 1440}
                onChange={(e) =>
                  update((t) => {
                    const o = (t.opensAtMin % 1440) + (e.target.checked ? 1440 : 0)
                    t.opensAtMin = o
                    t.submitFromMin = atOrAfter(t.submitFromMin % 1440, o)
                    t.dueAtMin = afterOpen(t.dueAtMin % 1440, t.submitFromMin)
                    t.dueByWeekday = t.dueByWeekday.map((d) => afterOpen(d % 1440, t.submitFromMin))
                  })
                }
              />
              Opens after midnight. A 12:30 am open still counts for the night before, so Friday&apos;s close is Friday&apos;s check.
            </label>
          </div>
          <div className="ck-esect">
            <label className="ck-check">
              <input
                type="checkbox"
                checked={t.dueByWeekday.length === 7}
                onChange={(e) =>
                  update((t) => void (t.dueByWeekday = e.target.checked ? Array(7).fill(t.dueAtMin) : []))
                }
              />
              It closes itself at a different time on some nights. For Night: 2:00 am after a 1 am close, 3:00 am after a 3 am close.
            </label>
            {t.dueByWeekday.length === 7 && (
              <div className="ck-days">
                {WEEK.map(([label, d]) => (
                  <label className="ck-field" key={d}>
                    <span className="ck-mono">{label}</span>
                    <input
                      className="ck-input"
                      type="time"
                      aria-label={`Closes itself on ${label}`}
                      value={toTime(t.dueByWeekday[d])}
                      onChange={(e) =>
                        update((t) => void (t.dueByWeekday[d] = afterOpen(fromTime(e.target.value), t.submitFromMin)))
                      }
                    />
                  </label>
                ))}
              </div>
            )}
          </div>
          <div className="ck-esect">
            <span className="ck-mono">Thanksgiving</span>
            <div className="ck-days">
              <label className="ck-field">
                <span className="ck-mono">On Thanksgiving</span>
                <select
                  className="ck-input"
                  aria-label={`${t.label} on Thanksgiving`}
                  value={t.thanksgivingOff ? "off" : t.thanksgivingDueMin != null ? "hours" : "usual"}
                  onChange={(e) =>
                    update((t) => {
                      const v = e.target.value
                      t.thanksgivingOff = v === "off"
                      if (v === "hours") {
                        t.thanksgivingOpensMin ??= 17 * 60
                        t.thanksgivingDueMin ??= 18 * 60
                      } else {
                        t.thanksgivingOpensMin = null
                        t.thanksgivingDueMin = null
                      }
                    })
                  }
                >
                  <option value="usual">Usual hours</option>
                  <option value="hours">Different hours</option>
                  <option value="off">Off for the day</option>
                </select>
              </label>
              {!t.thanksgivingOff && t.thanksgivingDueMin != null && (
                <>
                  <label className="ck-field">
                    <span className="ck-mono">Crew can see and submit from</span>
                    <input
                      className="ck-input"
                      type="time"
                      value={toTime(t.thanksgivingOpensMin ?? t.opensAtMin)}
                      onChange={(e) =>
                        update((t) => {
                          const o = fromTime(e.target.value)
                          t.thanksgivingOpensMin = o
                          t.thanksgivingDueMin = afterOpen((t.thanksgivingDueMin ?? 0) % 1440, o)
                        })
                      }
                    />
                  </label>
                  <label className="ck-field">
                    <span className="ck-mono">Closes itself at</span>
                    <input
                      className="ck-input"
                      type="time"
                      value={toTime(t.thanksgivingDueMin)}
                      onChange={(e) =>
                        update((t) => void (t.thanksgivingDueMin = afterOpen(fromTime(e.target.value), t.thanksgivingOpensMin ?? t.opensAtMin)))
                      }
                    />
                  </label>
                </>
              )}
            </div>
            <p className="ck-meta">
              {t.thanksgivingOff
                ? `The ${t.label} check doesn't run on Thanksgiving. Crew don't see it and it never counts as missed.`
                : t.thanksgivingDueMin != null
                  ? `On Thanksgiving crew can see and submit ${t.label} from ${label12(t.thanksgivingOpensMin ?? t.opensAtMin)}, and it closes itself at ${label12(t.thanksgivingDueMin)}.`
                  : `On Thanksgiving ${t.label} keeps its usual hours.`}
            </p>
          </div>
          {t.sections.map((s, si) => (
            <div className={`ck-esect${s.enabled ? "" : " ck-esect--off"}`} key={`${kind}-${si}`}>
              <div className="ck-erow">
                <span className="ck-mono">Section</span>
                <input
                  className="ck-input"
                  aria-label="Section name in English"
                  value={s.nameEn}
                  onChange={(e) => updateSection(si, (s) => void (s.nameEn = e.target.value))}
                />
                <input
                  className={`ck-input${s.nameEs ? "" : " ck-input--empty"}`}
                  aria-label="Section name in Spanish"
                  placeholder="En español…"
                  value={s.nameEs}
                  onChange={(e) => updateSection(si, (s) => void (s.nameEs = e.target.value))}
                />
                <span className="ck-row" style={{ gap: 10, flexWrap: "nowrap" }}>
                  <button
                    type="button"
                    role="switch"
                    className="ck-phototag ck-secswitch"
                    aria-checked={s.enabled}
                    aria-label={`${s.nameEn || "Section"}: ${s.enabled ? "on, crew see it" : "off, hidden from crew"}`}
                    onClick={() => updateSection(si, (s) => void (s.enabled = !s.enabled))}
                  >
                    <i aria-hidden />
                    {s.enabled ? "On" : "Off"}
                  </button>
                  {removing === s.id ? (
                    <>
                      <button type="button" className="ck-link" disabled={busy} onClick={() => removeSection(s.id)}>
                        Yes, remove
                      </button>
                      <button type="button" className="ck-link" onClick={() => setRemoving(null)}>
                        Keep
                      </button>
                    </>
                  ) : (
                    <button
                      {...actMarks(stateOf("remove"))}
                      type="button"
                      className="ck-link"
                      disabled={busy || t.sections.length === 1}
                      onClick={() => setRemoving(s.id)}
                    >
                      Remove section
                    </button>
                  )}
                </span>
              </div>
              {removing === s.id && (
                <p className="ck-meta ck-secoff">
                  Removes {s.nameEn || "this section"} and its {s.items.length} task{s.items.length === 1 ? "" : "s"} now, no Save
                  needed. Past checks keep what crew ticked. To hide it for a while instead, switch it off.
                </p>
              )}
              {!s.enabled && (
                <p className="ck-meta ck-secoff">
                  Off. Crew don&apos;t see this section or its {s.items.length} task{s.items.length === 1 ? "" : "s"}, and it
                  doesn&apos;t count toward the check. Everything stays saved: switch it on to bring it back as it is.
                </p>
              )}
              <div className="ck-erow ck-erow--head">
                <span />
                <span>English</span>
                <span>Español</span>
                <span />
              </div>
              {s.items.map((it, ii) => (
                <div className="ck-erow" key={it.id} data-reorder-row>
                  <Grip
                    label={`task ${ii + 1}${it.en ? `, ${it.en}` : ""}`}
                    {...reorder.grip(ii, (from, to) => updateSection(si, (s) => void s.items.splice(to, 0, ...s.items.splice(from, 1))))}
                  />
                  <input
                    className="ck-input"
                    aria-label={`Item ${ii + 1} in English`}
                    value={it.en}
                    onChange={(e) => updateSection(si, (s) => void (s.items[ii].en = e.target.value))}
                  />
                  <input
                    className={`ck-input${it.es ? "" : " ck-input--empty"}`}
                    aria-label={`Item ${ii + 1} in Spanish`}
                    placeholder="Shows English until filled in"
                    value={it.es}
                    onChange={(e) => updateSection(si, (s) => void (s.items[ii].es = e.target.value))}
                  />
                  <span className="ck-row" style={{ gap: 6, flexWrap: "nowrap" }}>
                  <button
                    type="button"
                    className="ck-phototag"
                    aria-pressed={it.photoRequired}
                    title="Crew must take a photo to tick this task"
                    onClick={() => updateSection(si, (s) => void (s.items[ii].photoRequired = !s.items[ii].photoRequired))}
                  >
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
                      <path d="M3 7h4l2-3h6l2 3h4v13H3z" />
                      <circle cx="12" cy="13" r="4" />
                    </svg>
                    {it.photoRequired ? "Photo required" : "No photo"}
                  </button>
                  <button
                    type="button"
                    className={`ck-phototag ck-howtag${hasHelp(it) ? " has" : ""}`}
                    aria-expanded={helpFor === it.id}
                    title="Photos and steps crew can open from this task"
                    onClick={() => setHelpFor((f) => (f === it.id ? null : it.id))}
                  >
                    {helpLabel(it)}
                  </button>
                  <button
                    type="button"
                    className="ck-iconbtn"
                    aria-label={`Remove item ${ii + 1}`}
                    onClick={() => updateSection(si, (s) => void s.items.splice(ii, 1))}
                  >
                    ✕
                  </button>
                  </span>
                  {helpFor === it.id && (
                    <HowToPanel
                      item={it}
                      onChange={(fn) => updateItem(kind, it.id, fn)}
                      onClose={() => setHelpFor(null)}
                    />
                  )}
                </div>
              ))}
              <div>
                <button
                  type="button"
                  className="ck-link"
                  onClick={() => updateSection(si, (s) => void s.items.push({ id: newId(), en: "", es: "", photoRequired: false, helpEn: "", helpEs: "", helpPhotos: [], helpTicks: false }))}
                >
                  + Add task
                </button>
              </div>
            </div>
          ))}
          <div className="ck-esect" style={{ borderBottom: 0 }}>
            <div className="ck-spread">
              <button
                type="button"
                className="ck-link"
                onClick={() =>
                  update((t) =>
                    void t.sections.push({
                      id: newId(),
                      nameEn: "",
                      nameEs: "",
                      enabled: true,
                      items: [{ id: newId(), en: "", es: "", photoRequired: false, helpEn: "", helpEs: "", helpPhotos: [], helpTicks: false }],
                    }),
                  )
                }
              >
                + Add section
              </button>
              <span className="ck-meta">Crew see changes straight away, and ticks already made stay on their task. Checks already sent keep the wording crew saw.</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

function photoCount(t: { sections: Array<{ enabled: boolean; items: Array<{ photoRequired: boolean }> }> }): number {
  return t.sections.reduce((n, s) => n + (s.enabled ? s.items.filter((i) => i.photoRequired).length : 0), 0)
}

const hasHelp = (i: EditorItem) => Boolean(i.helpEn.trim() || i.helpEs.trim() || i.helpPhotos.length)
function helpLabel(i: EditorItem): string {
  if (!hasHelp(i)) return "+ How-to"
  const n = i.helpPhotos.length
  return n ? `How-to · ${n} photo${n === 1 ? "" : "s"}` : "How-to · steps"
}

/**
 * One task's how-to, opened under its row: the owner's reference photos
 * (crew only look at them; they are never proof) and the steps, one per
 * line, in both languages. Changes join the list's own draft, so Save keeps
 * them with everything else.
 */
function HowToPanel({
  item,
  onChange,
  onClose,
}: {
  item: EditorItem
  onChange: (fn: (i: EditorItem) => void) => void
  onClose: () => void
}) {
  const [uploading, setUploading] = useState(0)
  const [error, setError] = useState("")
  const room = MAX_HELP_PHOTOS - item.helpPhotos.length

  const add = async (files: File[]) => {
    setError("")
    const take = files.slice(0, Math.max(0, room))
    if (files.length > take.length) setError(`A how-to holds up to ${MAX_HELP_PHOTOS} photos.`)
    setUploading((n) => n + take.length)
    for (const file of take) {
      try {
        const body = new FormData()
        body.append("photo", await shrinkPhoto(file), "photo.jpg")
        const res = await fetch("/api/checks/help-photo", { method: "POST", body })
        const out = (await res.json().catch(() => ({}))) as { key?: string; error?: string }
        if (!res.ok || !out.key) setError(out.error ?? "That photo didn't upload. Try again.")
        else {
          const key = out.key
          onChange((i) => void (i.helpPhotos = [...i.helpPhotos, key].slice(0, MAX_HELP_PHOTOS)))
        }
      } catch {
        setError("No connection. Try again.")
      } finally {
        setUploading((n) => n - 1)
      }
    }
  }
  const move = (from: number, to: number) =>
    onChange((i) => {
      const p = [...i.helpPhotos]
      p.splice(to, 0, ...p.splice(from, 1))
      i.helpPhotos = p
    })

  return (
    <div className="ck-howto" role="group" aria-label={`How-to for ${item.en || "this task"}`}>
      <div className="ck-howto__part">
        <span className="ck-mono">Photos · {item.helpPhotos.length} of {MAX_HELP_PHOTOS}</span>
        <div className="ck-howto__photos">
          {item.helpPhotos.map((key, pi) => (
            <figure key={key} className="ck-howto__photo">
              <img src={ownerHelpPhotoUrl(key)} alt={`How-to photo ${pi + 1}`} />
              <span className="ck-howto__n">{pi + 1}</span>
              <span className="ck-howto__tools">
                <button type="button" className="ck-iconbtn" aria-label={`Move photo ${pi + 1} earlier`} disabled={pi === 0} onClick={() => move(pi, pi - 1)}>
                  ‹
                </button>
                <button
                  type="button"
                  className="ck-iconbtn"
                  aria-label={`Move photo ${pi + 1} later`}
                  disabled={pi === item.helpPhotos.length - 1}
                  onClick={() => move(pi, pi + 1)}
                >
                  ›
                </button>
                <button
                  type="button"
                  className="ck-iconbtn"
                  aria-label={`Remove photo ${pi + 1}`}
                  onClick={() => onChange((i) => void (i.helpPhotos = i.helpPhotos.filter((k) => k !== key)))}
                >
                  ✕
                </button>
              </span>
            </figure>
          ))}
          {(room > 0 || uploading > 0) && (
            <label className="ck-howto__add" aria-disabled={uploading > 0}>
              <input
                type="file"
                accept="image/jpeg,image/png,image/webp"
                multiple
                disabled={uploading > 0}
                className="sr-only"
                onChange={(e) => {
                  const files = Array.from(e.target.files ?? [])
                  e.target.value = ""
                  if (files.length) void add(files)
                }}
              />
              {uploading > 0 ? "Uploading…" : "+ Add photo"}
            </label>
          )}
        </div>
        <p className="ck-meta" style={{ margin: 0 }}>
          From your phone or computer. Crew see photo 1 first. These only show crew where and how: they are not proof, so tasks
          marked Photo required still need crew to take their own.
        </p>
        {error && (
          <p className="ck-howto__err" role="alert">
            {error}
          </p>
        )}
      </div>
      <div className="ck-howto__part">
        <span className="ck-mono">Steps · one per line</span>
        <label className="ck-meta" style={{ display: "flex", gap: 8, alignItems: "center" }}>
          <input type="checkbox" checked={item.helpTicks} onChange={(e) => onChange((i) => void (i.helpTicks = e.target.checked))} />
          Crew tick each step on the list. The task ticks itself after the last step. Start a line with # for a heading, like
          &quot;# Main grill&quot;.
        </label>
        <div className="ck-howto__pair">
          <label>
            <span className="ck-meta">English</span>
            <textarea
              className="ck-input"
              rows={4}
              value={item.helpEn}
              placeholder={"Go to the kitchen, by the drink bibs.\nUse the ladder."}
              onChange={(e) => onChange((i) => void (i.helpEn = e.target.value))}
            />
          </label>
          <label>
            <span className="ck-meta">Español</span>
            <textarea
              className={`ck-input${item.helpEs ? "" : " ck-input--empty"}`}
              rows={4}
              value={item.helpEs}
              placeholder="Shows English until filled in"
              onChange={(e) => onChange((i) => void (i.helpEs = e.target.value))}
            />
          </label>
        </div>
      </div>
      <div className="ck-howto__foot">
        <span className="ck-meta">Save the checklist to keep it.</span>
        <button type="button" className="ck-link" onClick={onClose}>
          Close
        </button>
      </div>
    </div>
  )
}
