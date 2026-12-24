"use client"

import "@/styles/counter-checks-report.css"

import { useState, type CSSProperties } from "react"
import { useOnPhone, useSurfaceHref } from "@/components/counter"
import { ButtonLink } from "@/components/counter/ui"
import { setTaskPhoto } from "@/lib/counter/actions/checks-report"
import { checkDayHref, personHref } from "@/lib/counter/links"
import { IntentLink } from "@/components/counter/shell/intent-link"
import { count, each, type TaskView } from "@/lib/checks/report-view"
import { Face, Icon, Ring, SwitchRow, useSay } from "../kit"

/**
 * One task's last two weeks: a tile per night, what happened on the picked
 * one, who does it and when, and whether crew must add a photo. Drawn beside
 * the list on the Checks report, and on its own for links from other pages
 * (`/checks/task`).
 */
export function TaskPanel({ task, titled = true }: { task: TaskView; /** Off where the page's own title already names the task. */ titled?: boolean }) {
  const href = useSurfaceHref()
  const phone = useOnPhone()
  const { say, fail, bar } = useSay()
  const [picked, setPicked] = useState({ key: "", day: "" })
  // Shown the moment it is pressed; the saved value takes over when it lands.
  const [photos, setPhotos] = useState<Record<string, boolean>>({})

  const at = Math.max(0, task.days.findIndex((d) => d.day === (picked.key === task.key ? picked.day : task.open)))
  const day = task.days[at]
  const counted = task.days.filter((d) => d.tone !== "off").length
  const missed = `Missed ${task.n} of ${task.of} ${each(task.k, task.of)}`
  const photo = (task.itemId ? photos[task.itemId] : undefined) ?? task.photo

  const setPhoto = async (itemId: string, on: boolean, undo: boolean) => {
    setPhotos((p) => ({ ...p, [itemId]: on }))
    if (undo) say(on ? "Crew will be asked for a photo" : "No photo needed now", () => void setPhoto(itemId, !on, false))
    const r = await setTaskPhoto({ storeId: task.storeId, itemId, on }).catch(() => ({ ok: false as const, error: "Couldn't save. Check your connection and try again." }))
    if (r.ok) return
    setPhotos((p) => ({ ...p, [itemId]: !on }))
    fail(r.error)
  }

  return (
    <>
      <div className="ckk-head">
        {!phone && <Ring done={task.done} total={counted} tone={task.done < counted ? "bad" : undefined} />}
        <div>
          {titled ? (
            <>
              <b>{task.title}</b>
              <small>
                {task.store} · {task.k === 1 ? "Night" : "Morning"}. <span className={task.n > 0 ? "ckk-bad" : undefined}>{missed}</span>
              </small>
            </>
          ) : (
            <b><span className={task.n > 0 ? "ckk-bad" : undefined}>{missed}</span></b>
          )}
        </div>
      </div>
      <div className="ckk-scroll">
        <div key={task.key} className="ckk-swap">
          <h4 className="ckr-h">
            Last {task.days.length} {each(task.k, task.days.length)}
            <span>
              {task.done} {task.whole ? "opened" : "done"}
            </span>
          </h4>
          <div className="ckr-days">
            {task.days.slice(0, 7).map((d) => (
              <span key={d.weekday}>{d.weekday}</span>
            ))}
            {task.days.map((d) => (
              <button key={d.day} type="button" data-tone={d.tone} aria-pressed={d === day} aria-label={`${d.label}, ${d.what}`} onClick={() => setPicked({ key: task.key, day: d.day })}>
                <b>{d.date}</b>
                {d.tone === "off" ? <i aria-hidden>–</i> : <Icon name={d.tone === "no" ? "x" : "ok"} size={14} />}
              </button>
            ))}
            <i className="ckr-days__ring" style={{ "--c": at % 7, "--r": Math.floor(at / 7) } as CSSProperties} aria-hidden />
          </div>
          <div className="ckr-what">
            <p key={day.day} className="ckk-in" aria-live="polite">
              <b>
                {day.label}. <span className={day.tone === "no" ? "ckk-bad" : day.tone === "late" ? "ckk-warn" : day.tone === "ok" ? "ckk-good" : "ckk-mut"}>{day.what}</span>
              </b>
              {day.note && <small>{day.note}</small>}
            </p>
            {day.tone !== "off" && <ButtonLink href={href(checkDayHref({ storeId: task.storeId, day: day.day, kind: task.kind }))}>See that check</ButtonLink>}
          </div>
          <div className="ckr-facts">
            <div>
              <small>{task.whole ? "Who works it" : "Who does it"}</small>
              {task.who.length === 0 ? (
                <p>Nobody in these {task.days.length} days</p>
              ) : (
                <ul className="ckr-who">
                  {task.who.map((w) => (
                    <li key={w.id ?? w.name}>
                      <Face name={w.name} size={28} />
                      <span>
                        {w.id ? <IntentLink href={href(personHref(w.id))}>{w.name}</IntentLink> : <b>{w.name}</b>} <em>{count(w.times, "time")}</em>
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            {task.usual && (
              <div>
                <small>{task.whole ? "Usual last task" : "Usual time"}</small>
                <b>{task.usual}</b>
              </div>
            )}
          </div>
          {task.itemId && (
            <SwitchRow
              on={photo}
              title="Ask for a photo"
              hint="The crew adds a photo to finish this task"
              onToggle={() => void setPhoto(task.itemId!, !photo, true)}
            />
          )}
          <div className="ckr-acts">
            {/* "Remind the crew" goes here, before this button, once crew messages are in. */}
            <ButtonLink href={href(`/dashboard/checks/checklists?${new URLSearchParams({ store: task.storeId, kind: task.kind, ...(task.itemId ? { item: task.itemId } : {}) })}`)}>Open its checklist</ButtonLink>
          </div>
        </div>
      </div>
      {bar}
    </>
  )
}
