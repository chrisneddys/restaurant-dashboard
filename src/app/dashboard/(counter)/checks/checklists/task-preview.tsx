"use client"

import { useState } from "react"
import type { EditorItem } from "@/lib/counter/adapters/checks"
import { crewHelp, tickLinesFor } from "@/lib/checks/help"
import { StepWords } from "./task-ui"

/**
 * Preview on a phone: the task as crew see it on /checks/<code>, drawn in the
 * crew page's own colours, read through the same functions the crew page
 * uses (`crewHelp`, `tickLinesFor`), so Spanish that doesn't line up shows the
 * English here too. Ticks are local: tapping a step changes nothing saved.
 * Loaded only when the owner opens it.
 */
export function TaskPreview({ item, sectionName }: { item: EditorItem; sectionName: string }) {
  const [lang, setLang] = useState<"en" | "es">("en")
  const [done, setDone] = useState<ReadonlySet<number>>(() => new Set())
  const help = crewHelp(item)
  const lines = help?.ticks ? tickLinesFor(help, lang) : null
  const total = lines ? lines.filter((l) => l.k !== null).length : 0
  const ticked = lines ? lines.filter((l) => l.k !== null && done.has(l.k)).length : 0
  const finished = lines !== null && total > 0 && ticked === total && !item.photoRequired
  const name = (lang === "es" && item.es.trim()) || item.en.trim() || "New task"
  const howLines = help && !help.ticks ? (lang === "es" && help.es.length ? help.es : help.en) : []

  const tap = (k: number) =>
    setDone((s) => {
      const n = new Set(s)
      if (n.has(k)) n.delete(k)
      else n.add(k)
      return n
    })

  return (
    <div className="ckt-prev" aria-label="Preview on a phone" role="group">
      <div className="ckt-prev__bar">
        <span>{sectionName || "Section"}</span>
        <span className="ckt-prev__lang" role="group" aria-label="Preview language">
          <button type="button" aria-pressed={lang === "en"} onClick={() => setLang("en")}>
            EN
          </button>
          <button type="button" aria-pressed={lang === "es"} onClick={() => setLang("es")}>
            ES
          </button>
        </span>
      </div>
      <div className={`ckt-prev__task${finished ? " done" : ""}`}>
        <span className="ckt-prev__ck" aria-hidden>
          {finished ? "✓" : item.photoRequired ? "◎" : ""}
        </span>
        <span>
          <b>{name}</b>
          {lines && total > 0 && (
            <>
              <span className="ckt-prev__count">
                {lang === "es" ? `${total} ${total === 1 ? "paso" : "pasos"} · ${ticked} hechos` : `${total} ${total === 1 ? "step" : "steps"} · ${ticked} done`}
              </span>
              <span className="ckt-prev__meter" aria-hidden>
                {lines.map((l) => (l.k === null ? null : <i key={l.k} className={done.has(l.k) ? "on" : ""} />))}
              </span>
            </>
          )}
          {item.photoRequired && !finished && <span className="ckt-prev__need">{lang === "es" ? "Foto requerida" : "Photo required"}</span>}
        </span>
      </div>

      {lines && total > 0 && (
        <div className="ckt-prev__steps">
          {lines.map((l, n) =>
            l.k === null ? (
              <b key={`h${n}`} className="ckt-prev__head">
                {l.head}
              </b>
            ) : (
              <button key={l.k} type="button" className={`ckt-prev__step${done.has(l.k) ? " done" : ""}`} aria-pressed={done.has(l.k)} onClick={() => tap(l.k!)}>
                <span className="ckt-prev__ck" aria-hidden>
                  {done.has(l.k) ? "✓" : ""}
                </span>
                <span>
                  <StepWords text={l.text} tagClass="ckt-prev__temp" />
                </span>
              </button>
            ),
          )}
          {ticked === total && (
            <p className="ckt-prev__done" role="status">
              {item.photoRequired
                ? lang === "es"
                  ? "Ahora toma la foto para terminar."
                  : "Now take the photo to finish it."
                : lang === "es"
                  ? `Listo. ${name} está marcada.`
                  : `All done. ${name} is ticked.`}
            </p>
          )}
        </div>
      )}

      {howLines.length > 0 && (
        <div className="ckt-prev__how">
          <span className="ckt-prev__label">{lang === "es" ? "Cómo" : "How"}</span>
          <ol>
            {howLines.map((l, n) =>
              l.startsWith("#") ? (
                <li key={n} className="ckt-prev__head">
                  {l.replace(/^#+\s*/, "")}
                </li>
              ) : (
                <li key={n}>
                  <StepWords text={l} tagClass="ckt-prev__temp" />
                </li>
              ),
            )}
          </ol>
        </div>
      )}
      {help && help.photos.length > 0 && (
        <p className="ckt-prev__photos">
          {help.photos.length} {help.photos.length === 1 ? "photo" : "photos"} {lang === "es" ? "en Cómo" : "under How"}
        </p>
      )}
      {done.size > 0 && (
        <button type="button" className="ckt-link" onClick={() => setDone(new Set())}>
          Untick all
        </button>
      )}
    </div>
  )
}
