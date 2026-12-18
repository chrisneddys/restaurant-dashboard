"use client"

import { memo, useRef, useState, type KeyboardEvent } from "react"
import type { EditorItem, EditorSection, EditorTemplate } from "@/lib/counter/adapters/checks"
import { Grip, useDragReorder } from "@/components/counter/ui"
import { isNew, plural, stepCount } from "./draft"
import { useSettle, useSlideMark } from "./motion"
import { Switch } from "./switch"

/**
 * The Tasks tab's list: each section with its one-line tasks. A row says the
 * task, how many steps, whether it needs a photo and whether it has Spanish;
 * tapping it opens the task beside the list (desk) or in a sheet (phone).
 *
 * Rows and sections are memoised and every handler they get is stable, so
 * typing in the open task draws only that task's row again.
 */

type Handlers = {
  onSelect: (id: string) => void
  onMoveItem: (sectionId: string, from: number, to: number) => void
  onMoveSection: (from: number, to: number) => void
  onAddItem: (sectionId: string, en: string) => void
  onSectionChange: (sectionId: string, patch: Partial<EditorSection>) => void
  onRemoveSection: (sectionId: string) => void
  /** Adds an empty section and returns its id. */
  onAddSection: () => string
  /** Fetch the task editor's code before the first tap. */
  onWarm?: () => void
}

export function TaskList({
  template,
  selected,
  rowKeys,
  leaving,
  sectionNote,
  ...h
}: {
  template: EditorTemplate
  selected: string | null
  rowKeys: ReadonlyMap<string, string>
  leaving: ReadonlySet<string>
  sectionNote: { id: string; text: string } | null
} & Handlers) {
  const list = useRef<HTMLDivElement>(null)
  const mark = useRef<HTMLSpanElement>(null)
  // A new section's name box takes the focus once it is drawn.
  const [focusSection, setFocusSection] = useState<string | null>(null)
  useSlideMark(list, mark, `${selected}|${template.sections.map((s) => `${s.id}:${s.items.length}:${s.enabled}`).join(",")}`)
  const keyOf = (id: string) => rowKeys.get(id) ?? id
  useSettle(list, template.sections.map((s) => keyOf(s.id)).join(","))
  const canRemove = template.sections.length > 1

  return (
    <div className="ckl-list" ref={list} onPointerEnter={h.onWarm}>
      <span className="ckl-mark" ref={mark} aria-hidden />
      {template.sections.map((s, si) => (
        <SectionCard
          key={keyOf(s.id)}
          flipKey={keyOf(s.id)}
          section={s}
          index={si}
          selected={selected && s.items.some((i) => i.id === selected) ? selected : null}
          rowKeys={rowKeys}
          leaving={leaving}
          note={sectionNote?.id === s.id ? sectionNote.text : null}
          canRemove={canRemove}
          autoFocus={focusSection === s.id}
          {...h}
        />
      ))}
      <button type="button" className="ckl-addsec" onClick={() => setFocusSection(h.onAddSection())}>
        + Add a section
      </button>
      <p className="ckl-foot">Crew see changes straight away, and ticks already made stay on their task. Checks already sent keep the wording crew saw.</p>
    </div>
  )
}

const SectionCard = memo(function SectionCard({
  section: s,
  flipKey,
  index,
  selected,
  rowKeys,
  leaving,
  note,
  canRemove,
  autoFocus,
  onSelect,
  onMoveItem,
  onMoveSection,
  onAddItem,
  onSectionChange,
  onRemoveSection,
}: {
  section: EditorSection
  flipKey: string
  index: number
  selected: string | null
  rowKeys: ReadonlyMap<string, string>
  leaving: ReadonlySet<string>
  note: string | null
  canRemove: boolean
  autoFocus: boolean
} & Omit<Handlers, "onAddSection" | "onWarm">) {
  const reorder = useDragReorder()
  const rows = useRef<HTMLDivElement>(null)
  const [confirming, setConfirming] = useState(false)
  const [draft, setDraft] = useState("")
  const keyOf = (id: string) => rowKeys.get(id) ?? id
  useSettle(rows, s.items.map((i) => keyOf(i.id)).join(","))
  const n = s.items.length
  const noName = !s.nameEn.trim()

  const add = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== "Enter" || e.nativeEvent.isComposing) return
    e.preventDefault()
    const en = draft.trim()
    if (!en) return
    onAddItem(s.id, en)
    setDraft("")
  }

  return (
    <section
      className="ckl-sec"
      data-reorder-row
      data-flip-key={flipKey}
      data-off={s.enabled ? undefined : ""}
      data-fresh={isNew(flipKey) ? "" : undefined}
      aria-label={s.nameEn || "New section"}
    >
      <div className="ckl-sec__head">
        <Grip label={`section ${index + 1}${s.nameEn ? `, ${s.nameEn}` : ""}`} {...reorder.grip(index, onMoveSection)} />
        <div className="ckl-sec__names">
          <input
            className="ckl-quiet ckl-sec__en"
            aria-label="Section name in English"
            aria-invalid={noName || undefined}
            placeholder="Name this section"
            value={s.nameEn}
            // A section just added is named straight away.
            autoFocus={autoFocus}
            onChange={(e) => onSectionChange(s.id, { nameEn: e.target.value })}
          />
          <input
            className="ckl-quiet ckl-sec__es"
            aria-label="Section name in Spanish"
            placeholder="En español…"
            value={s.nameEs}
            onChange={(e) => onSectionChange(s.id, { nameEs: e.target.value })}
          />
        </div>
        <span className="ckl-sec__count">{plural(n, "task")}</span>
        <span className="ckl-sec__tools">
          <Switch
            on={s.enabled}
            text={s.enabled ? "Shown to crew" : "Hidden"}
            label={`${s.nameEn || "Section"}: ${s.enabled ? "on, crew see it" : "off, hidden from crew"}`}
            onToggle={() => onSectionChange(s.id, { enabled: !s.enabled })}
          />
          {confirming ? (
            <>
              <button
                type="button"
                className="ck-link"
                onClick={() => {
                  setConfirming(false)
                  onRemoveSection(s.id)
                }}
              >
                Yes, remove
              </button>
              <button type="button" className="ck-link" onClick={() => setConfirming(false)}>
                Keep
              </button>
            </>
          ) : (
            <button type="button" className="ck-link" disabled={!canRemove} onClick={() => setConfirming(true)}>
              Remove
            </button>
          )}
        </span>
      </div>
      {noName && <p className="ckl-sec__note" data-tone="bad">Name this section and it saves.</p>}
      {confirming && (
        <p className="ckl-sec__note">
          Removes {s.nameEn || "this section"} and its {plural(n, "task")} now. Past checks keep what crew ticked. To hide it
          for a while instead, switch it off.
        </p>
      )}
      {note && (
        <p className="ckl-sec__note" data-tone="bad" role="alert">
          {note}
        </p>
      )}
      {!s.enabled && (
        <p className="ckl-sec__note">
          Off. Crew don&apos;t see this section or its {plural(n, "task")}, and it doesn&apos;t count toward the check. Everything
          stays saved: switch it on to bring it back as it is.
        </p>
      )}
      <div className="ckl-rows" ref={rows}>
        {s.items.map((it, ii) => (
          <TaskRow
            key={keyOf(it.id)}
            rowKey={keyOf(it.id)}
            item={it}
            index={ii}
            sectionId={s.id}
            selected={selected === it.id}
            leaving={leaving.has(it.id)}
            onSelect={onSelect}
            onMove={onMoveItem}
          />
        ))}
      </div>
      <div className="ckl-add">
        <input
          className="ckl-quiet"
          aria-label={`New task in ${s.nameEn || "this section"}`}
          placeholder="+ Type a new task and press Enter"
          enterKeyHint="done"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={add}
        />
      </div>
    </section>
  )
})

const TaskRow = memo(function TaskRow({
  item,
  rowKey,
  index,
  sectionId,
  selected,
  leaving,
  onSelect,
  onMove,
}: {
  item: EditorItem
  rowKey: string
  index: number
  sectionId: string
  selected: boolean
  leaving: boolean
  onSelect: (id: string) => void
  onMove: (sectionId: string, from: number, to: number) => void
}) {
  const reorder = useDragReorder()
  const steps = stepCount(item)
  const hasEs = Boolean(item.es.trim())
  // What the row showed when it was first drawn: a chip that turns up later pops in.
  const [first] = useState(() => ({ steps: steps > 0, photo: item.photoRequired, es: hasEs }))
  const name = item.en.trim()
  return (
    <div
      className="ckl-row"
      data-reorder-row
      data-flip-key={rowKey}
      data-selected={selected ? "" : undefined}
      data-fresh={isNew(rowKey) ? "" : undefined}
      data-leaving={leaving ? "" : undefined}
    >
      <Grip label={`task ${index + 1}${name ? `, ${name}` : ""}`} {...reorder.grip(index, (from, to) => onMove(sectionId, from, to))} />
      <button type="button" className="ckl-row__pick" aria-pressed={selected} onClick={() => onSelect(item.id)}>
        <span className="ckl-row__name" data-missing={name ? undefined : ""}>
          {name || "Name this task"}
        </span>
        {steps > 0 && (
          <span className="ckl-chip ckl-chip--steps" data-pop={first.steps ? undefined : ""}>
            {plural(steps, "step")}
          </span>
        )}
        {item.photoRequired && (
          <span className="ckl-chip" data-pop={first.photo ? undefined : ""}>
            Photo
          </span>
        )}
        {hasEs ? (
          <span className="ckl-chip ckl-chip--lang" data-pop={first.es ? undefined : ""}>
            EN · ES
          </span>
        ) : (
          <span className="ckl-chip ckl-chip--lang ckl-chip--nolang">No Spanish</span>
        )}
        <span className="ckl-row__go" aria-hidden>
          ›
        </span>
      </button>
    </div>
  )
})
