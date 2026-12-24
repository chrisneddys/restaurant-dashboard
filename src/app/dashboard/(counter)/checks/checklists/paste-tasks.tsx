"use client"

import { useState } from "react"
import { Button } from "@/components/counter/ui/button"
import type { EditorTemplate } from "@/lib/counter/adapters/checks-checklists"
import { pasteTasks, plural } from "./draft"
import { Sheet } from "./row-menu"

/**
 * A whole list pasted in at once: each line is a task, a line ending in a
 * colon starts a section. Says what it will make before it makes it.
 */
export function PasteTasks({ template: t, phone, onAdd, onClose }: { template: EditorTemplate; phone: boolean; onAdd: (text: string, sectionId: string) => void; onClose: () => void }) {
  const [text, setText] = useState("")
  const [into, setInto] = useState(t.sections[0]?.id ?? "")
  const p = pasteTasks(t, text, into)
  const n = p.added.length
  return (
    <Sheet label="Paste tasks" phone={phone} onClose={onClose}>
      <p className="cle-meta">One task on each line. End a line with a colon to start a section, like “Grill:”.</p>
      <textarea data-autofocus className="cle-field cle-paste" aria-label="Tasks to add" rows={8} value={text} placeholder={"Wipe the counters\nLock the back door"} onChange={(e) => setText(e.target.value)} />
      {t.sections.length > 1 && (
        <label className="cle-paste__to">
          Lines with no section go to
          <select className="cle-field" value={into} onChange={(e) => setInto(e.target.value)}>
            {t.sections.map((s) => (
              <option key={s.id} value={s.id}>
                {s.nameEn || "New section"}
              </option>
            ))}
          </select>
        </label>
      )}
      {p.problem ? (
        <p className="cle-bad" role="alert">
          {p.problem}
        </p>
      ) : (
        n > 0 && (
          <p className="cle-meta" role="status">
            Adds {plural(n, "task")}
            {p.sections.length > 0 ? ` and ${plural(p.sections.length, "new section")}` : ""}.
          </p>
        )
      )}
      <div className="cle-sheet__do">
        <Button onClick={onClose}>Cancel</Button>
        <Button
          variant="primary"
          disabled={n === 0 || p.problem !== null}
          onClick={() => {
            onAdd(text, into)
            onClose()
          }}
        >
          {n > 0 && !p.problem ? `Add ${plural(n, "task")}` : "Add"}
        </Button>
      </div>
    </Sheet>
  )
}
