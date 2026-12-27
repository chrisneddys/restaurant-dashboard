"use client"

import { useState } from "react"
import { Button, useAct } from "@/components/counter/ui"
import { MAX_EXTRA_TASK_CHARS, newMessageId } from "@/lib/checks/message-types"
import { repeatWords, type RepeatDays } from "@/lib/checks/repeats"
import { addCheckRepeat, changeCheckRepeat, stopCheckRepeat } from "@/lib/counter/actions/checks"
import type { EditorRepeat, EditorTemplate } from "@/lib/counter/adapters/checks-checklists"
import { safely } from "@/lib/counter/safely"
import { Icon, SwitchRow } from "../kit"
import { daysPicked, RepeatPick } from "../repeat-days"
import { plural } from "./draft"
import { Sheet } from "./row-menu"

const TOP = 6

/**
 * The tasks that are on this check only on certain days, under its everyday
 * list. Each is changed or stopped in its own sheet and saves by itself: it is
 * not part of the list's own draft.
 */
export function RepeatList({ template: t, repeats, today, phone, say }: { template: EditorTemplate; repeats: EditorRepeat[]; today: string; phone: boolean; say: (text: string) => void }) {
  const [open, setOpen] = useState<EditorRepeat | "new" | null>(null)
  const [all, setAll] = useState(false)
  const shown = all ? repeats : repeats.slice(0, TOP)
  return (
    <section className="ckr-list" aria-label="Repeating tasks">
      <div className="cle-h">
        <h4>Repeating tasks</h4>
        <span>{repeats.length > 0 ? plural(repeats.length, "task") : ""}</span>
      </div>
      <p className="cle-meta">On crew’s list only on the days you pick.</p>
      <ul className="cle-ul">
        {shown.map((r) => (
          <li key={r.id}>
            <button type="button" className="ckr-row" onClick={() => setOpen(r)}>
              <span>
                {r.en}
                <small>
                  {repeatWords(r)}
                  {r.photoRequired ? ", with a photo" : ""}
                </small>
              </span>
              <Icon name="right" />
            </button>
          </li>
        ))}
      </ul>
      <div className="cle-rowb">
        {repeats.length > shown.length && (
          <button type="button" className="cle-link" onClick={() => setAll(true)}>
            Show all {repeats.length}
          </button>
        )}
        <button type="button" className="cle-link" onClick={() => setOpen("new")}>
          <Icon name="plus" /> Add a repeating task
        </button>
      </div>
      {open && <RepeatSheet template={t} repeat={open === "new" ? null : open} today={today} phone={phone} say={say} onClose={() => setOpen(null)} />}
    </section>
  )
}

function RepeatSheet({ template: t, repeat, today, phone, say, onClose }: { template: EditorTemplate; repeat: EditorRepeat | null; today: string; phone: boolean; say: (text: string) => void; onClose: () => void }) {
  const [id] = useState(() => repeat?.id ?? newMessageId())
  const [text, setText] = useState(repeat?.en ?? "")
  const [days, setDays] = useState<RepeatDays>(() => (repeat ? { weekdays: repeat.weekdays, monthDay: repeat.monthDay } : { weekdays: [], monthDay: null }))
  const [photoRequired, setPhoto] = useState(repeat?.photoRequired ?? false)
  const [error, setError] = useState<string | null>(null)
  const { act, stateOf } = useAct()
  const ready = text.trim() !== "" && daysPicked(days)
  const run = (key: string, said: string, write: () => Promise<{ ok: true } | { ok: false; error: string }>) =>
    act(key, async () => {
      setError(null)
      const r = await safely(() => write())
      if (r.ok) {
        say(said)
        onClose()
      } else setError(r.error)
      return r
    })
  const save = () => {
    const fields = { id, text: text.trim(), photoRequired, ...days }
    void run("save", "Saved", () => (repeat ? changeCheckRepeat(fields) : addCheckRepeat({ ...fields, kind: t.kind as "MORNING" | "EVENING", storeId: t.storeId })))
  }
  return (
    <Sheet label={repeat ? "Repeating task" : `Repeating task for ${t.storeName} ${t.label}`} phone={phone} onClose={onClose}>
      <label className="cle-f">
        <span className="cle-grow" data-v={text}>
          <textarea
            className="cle-field"
            rows={1}
            aria-label="What needs doing"
            placeholder="What needs doing?"
            maxLength={MAX_EXTRA_TASK_CHARS}
            value={text}
            onChange={(e) => setText(e.target.value.replace(/\n/g, " "))}
          />
        </span>
      </label>
      <RepeatPick value={days} day={today} onChange={(d) => d && setDays(d)} />
      <SwitchRow on={photoRequired} title="Ask for a photo" onToggle={() => setPhoto((p) => !p)} />
      {repeat && <p className="cle-meta">Crew who have the check open see your change right away.</p>}
      {error && (
        <p className="cle-bad" role="alert">
          {error}
        </p>
      )}
      <div className="cle-sheet__do">
        {repeat ? (
          <Button state={stateOf("stop")} onClick={() => void run("stop", "Stopped. It’s off the list.", () => stopCheckRepeat({ id }))}>
            Stop this task
          </Button>
        ) : (
          <Button onClick={onClose}>Cancel</Button>
        )}
        <Button variant="primary" state={stateOf("save")} disabled={!ready} onClick={save}>
          {repeat ? "Save" : "Add"}
        </Button>
      </div>
    </Sheet>
  )
}
