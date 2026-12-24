"use client"

import { useEffect, useRef, useState } from "react"
import { Button } from "@/components/counter/ui/button"
import { Tabs } from "@/components/counter/ui/tabs"
import type { EditorItem, EditorTemplate } from "@/lib/counter/adapters/checks-checklists"
import { crewHelp, helpLines, ownerHelpPhotoUrl, tickLinesFor } from "@/lib/checks/help"
import { CHECK_LABEL } from "@/lib/checks/time"
import { Icon, SwitchRow } from "../kit"
import { plural } from "./draft"
import { label12 } from "./hours-model"
import { Field, Glyph, StepWords } from "./task-ui"

type Lang = "en" | "es"

/** Words crew see on their own page, the few this preview needs. */
const WORDS = {
  en: { closes: "closes", photo: "Photo required", none: "Nothing to do here right now.", steps: (n: number) => plural(n, "step") },
  es: { closes: "cierra", photo: "Foto requerida", none: "No hay lista ahora.", steps: (n: number) => plural(n, "paso") },
} as const

/**
 * The list as crew see it on their phone, in English or Spanish, read through
 * the same functions their page uses (`crewHelp`, `tickLinesFor`), so Spanish
 * steps that don't line up show in English here too. Ticks made here are only
 * a try-out: nothing is sent. The tapped task's wording can be changed beside it.
 */
export function CrewView({ template: t, first, phone, onItemChange, onOpen }: { template: EditorTemplate; first: string | null; phone: boolean; onItemChange: (id: string, patch: Partial<EditorItem>) => void; onOpen: (id: string) => void }) {
  const [lang, setLang] = useState<Lang>("en")
  const [picked, setPicked] = useState(first)
  /** Ticked here: a task's id, or "<task>#<step>". */
  const [done, setDone] = useState<ReadonlySet<string>>(() => new Set())
  const [toSpanish, setToSpanish] = useState(false)
  const words = WORDS[lang]
  const sections = t.sections.filter((s) => s.enabled && s.items.length > 0)
  const all = sections.flatMap((s) => s.items)
  const noSpanish = all.filter((i) => !i.es.trim())
  const task = all.find((i) => i.id === picked) ?? null
  const say = (en: string, es: string) => (lang === "es" && es.trim()) || en.trim() || "New task"

  const stepsOf = (i: EditorItem) => {
    const help = crewHelp(i)
    if (!help) return { help, lines: [], total: 0 }
    // Steps crew only read show in Spanish as written; ticked ones have to line up with the English.
    const lines = help.ticks ? tickLinesFor(help, lang) : helpLines(lang === "es" && help.es.length > 0 ? help.es : help.en)
    return { help, lines, total: lines.filter((l) => l.k !== null).length }
  }
  const isDone = (i: EditorItem) => {
    if (done.has(i.id)) return true
    const { help, lines, total } = stepsOf(i)
    return Boolean(help?.ticks) && total > 0 && !i.photoRequired && lines.every((l) => l.k === null || done.has(`${i.id}#${l.k}`))
  }
  const flip = (id: string) =>
    setDone((d) => {
      const n = new Set(d)
      if (!n.delete(id)) n.add(id)
      return n
    })
  const tap = (i: EditorItem) => {
    const { help } = stepsOf(i)
    setToSpanish(false)
    if (picked === i.id) return setPicked(null)
    setPicked(i.id)
    // A task crew tick in one tap ticks here too; one with steps opens to them.
    if (!help?.ticks && !done.has(i.id)) flip(i.id)
  }
  const n = all.filter(isDone).length

  const screen = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const box = screen.current
    const el = picked && box?.querySelector<HTMLElement>(`[data-id="${CSS.escape(picked)}"]`)
    if (!box || !el) return
    if (el.offsetTop < box.scrollTop || el.offsetTop + el.offsetHeight > box.scrollTop + box.clientHeight) box.scrollTop = el.offsetTop - 40
  }, [picked])
  const fields = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (toSpanish) fields.current?.querySelectorAll<HTMLElement>("textarea")[1]?.focus()
  }, [toSpanish, picked])

  return (
    <div className="cle-cv">
      <div className="cle-cv__side">
        <Tabs
          label="Language"
          active={lang}
          onSelect={(k) => setLang(k as Lang)}
          items={[
            { key: "en", label: "English" },
            { key: "es", label: "Spanish" },
          ]}
        />
        {task ? (
          <div key={task.id} className="cle-cv__edit ckk-in" ref={fields}>
            <Field label="Name" value={task.en} placeholder="What crew do" bad={!task.en.trim()} onChange={(en) => onItemChange(task.id, { en })} />
            <Field label="Spanish name" value={task.es} placeholder="Crew see English until you add it" onChange={(es) => onItemChange(task.id, { es })} />
            <SwitchRow title="Photo required" on={task.photoRequired} onToggle={() => onItemChange(task.id, { photoRequired: !task.photoRequired })} />
            <Button onClick={() => onOpen(task.id)}>
              <Glyph name="pen" /> Open this task
            </Button>
          </div>
        ) : (
          <p className="cle-say">{phone ? "Tap" : "Press"} a task to change its wording. Ticks here are only a try-out.</p>
        )}
        {!task && !phone && noSpanish.length > 0 && (
          <div className="cle-no">
            <b>{plural(noSpanish.length, "task")} with no Spanish</b>
            {noSpanish.slice(0, 3).map((i) => (
              <button
                key={i.id}
                type="button"
                onClick={() => {
                  setPicked(i.id)
                  setToSpanish(true)
                }}
              >
                <span>{i.en || "New task"}</span>
                <b>Add it</b>
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="cle-dv" role="group" aria-label="What crew see on their phone">
        <div className="cle-dv__head">
          <span>
            <b>{t.storeName}</b>
            <small>
              {CHECK_LABEL[t.kind][lang]} · {words.closes} {label12(t.dueAtMin)}
            </small>
          </span>
          <strong>
            {n}/{all.length}
          </strong>
          <i aria-hidden>
            <u style={{ transform: `scaleX(${all.length ? n / all.length : 0})` }} />
          </i>
        </div>
        <div className="cle-dv__list" ref={screen} tabIndex={0} role="group" aria-label="Tasks">
          {!t.enabled || all.length === 0 ? (
            <p className="cle-dv__none">{words.none}</p>
          ) : (
            sections.map((s) => (
              <section key={s.id}>
                <h5>{say(s.nameEn, s.nameEs)}</h5>
                {s.items.map((i) => {
                  const { help, lines, total } = stepsOf(i)
                  const open = picked === i.id
                  return (
                    <div key={i.id} className="cle-p" data-id={i.id} data-done={isDone(i) ? "" : undefined} data-on={open ? "" : undefined}>
                      <button type="button" aria-expanded={help ? open : undefined} onClick={() => tap(i)}>
                        <i aria-hidden>
                          <Icon name="ok" size={13} />
                        </i>
                        <span>
                          {say(i.en, i.es)}
                          {i.photoRequired ? (
                            <small>
                              <Icon name="cam" size={15} /> {words.photo}
                            </small>
                          ) : (
                            total > 0 && <small>{words.steps(total)}</small>
                          )}
                        </span>
                      </button>
                      {open && help && (
                        <div className="cle-p__in ckk-in">
                          {help.photos.length > 0 && (
                            <div className="cle-p__pics">
                              {help.photos.map((k, x) => (
                                // The owner's own upload behind a signed-in route, already shrunk.
                                <img key={k} src={ownerHelpPhotoUrl(k)} alt={`How-to photo ${x + 1}`} loading="lazy" decoding="async" />
                              ))}
                            </div>
                          )}
                          {lines.map((l, x) =>
                            l.k === null ? (
                              <h6 key={`h${x}`}>{l.head}</h6>
                            ) : help.ticks ? (
                              <button key={l.k} type="button" aria-pressed={done.has(`${i.id}#${l.k}`)} onClick={() => flip(`${i.id}#${l.k}`)}>
                                <i aria-hidden>
                                  <Icon name="ok" size={13} />
                                </i>
                                <span>
                                  <StepWords text={l.text} />
                                </span>
                              </button>
                            ) : (
                              <p key={l.k}>
                                <StepWords text={l.text} />
                              </p>
                            ),
                          )}
                        </div>
                      )}
                    </div>
                  )
                })}
              </section>
            ))
          )}
        </div>
      </div>
    </div>
  )
}
