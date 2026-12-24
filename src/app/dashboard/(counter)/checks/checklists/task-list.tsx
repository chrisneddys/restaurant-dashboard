"use client"

import dynamic from "next/dynamic"
import { memo, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type RefObject } from "react"
import type { EditorItem, EditorSection, EditorTemplate } from "@/lib/counter/adapters/checks-checklists"
import { useReducedMotion } from "@/components/counter/motion/use-reduced-motion"
import { LoadingBlock } from "@/components/counter/surface/loading-block"
import { Button, Grip } from "@/components/counter/ui"
import { Icon } from "../kit"
import { plural, stepLines } from "./draft"
import { scrollerOf, useDragList, useGlide } from "./motion"
import { Field } from "./task-ui"

/**
 * The Tasks tab: each section with its one-line tasks. A row says the task,
 * its steps, whether it needs a photo and when it has no Spanish; tapping it
 * opens it in place to change.
 *
 * Rows and sections are memoised and every handler they get is stable, so
 * typing in the open task draws only that task's row again.
 */

// The open task's own code: the list paints without it, and it is fetched
// once the page is idle, or when the pointer reaches the list.
export const loadTaskPanel = () => import("./task-panel")
const TaskPanel = dynamic(() => loadTaskPanel().then((m) => m.TaskPanel), { loading: () => <LoadingBlock /> })
const warm = () => void loadTaskPanel()

type Handlers = {
  onSelect: (id: string | null) => void
  onItemChange: (id: string, patch: Partial<EditorItem>) => void
  onRemoveItem: (id: string) => void
  onMoveItem: (sectionId: string, from: number, to: number) => void
  onAddItem: (sectionId: string, en: string) => void
  onSectionChange: (sectionId: string, patch: Partial<EditorSection>) => void
  /** The ⋯ of a task or a section. */
  onMenu: (what: "task" | "section", id: string, button: Element) => void
  onNamed: () => void
  /** See this task as crew do. */
  onTry: (id: string) => void
  say: (text: string, undo?: () => void) => void
}

export function TaskList({
  template,
  selected,
  naming,
  rowKeys,
  leaving,
  head,
  onAddSection,
  onTurnOn,
  ...h
}: {
  template: EditorTemplate
  selected: string | null
  /** The section whose names are open to change. */
  naming: string | null
  rowKeys: ReadonlyMap<string, string>
  leaving: ReadonlySet<string>
  /** The bar that stays at the top of the phone's screen, so a task is never scrolled under it. */
  head: RefObject<HTMLElement | null>
  onAddSection: () => void
  onTurnOn: () => void
} & Handlers) {
  const list = useRef<HTMLDivElement>(null)
  useGlide(list, "data-f")
  useKeepInView(list, head, selected ?? naming)
  // Rows rise one after another on the first paint only; one added later comes straight in.
  useEffect(() => {
    const t = setTimeout(() => list.current?.setAttribute("data-settled", ""), 700)
    return () => clearTimeout(t)
  }, [])
  const keyOf = (id: string) => rowKeys.get(id) ?? id

  return (
    <div className="cle-list" ref={list} onPointerEnter={warm}>
      {!template.enabled && (
        <div className="cle-off ckk-in" data-f="off">
          <span>
            <b>This check is off.</b> Crew don’t see it and it never counts as missed. Your list stays saved.
          </span>
          <Button className="cle-dark" onClick={onTurnOn}>
            Turn on
          </Button>
        </div>
      )}
      {template.sections.map((s, n) => {
        const first = template.sections.slice(0, n).reduce((sum, x) => sum + x.items.length, 0)
        return (
          <SectionPart
            key={keyOf(s.id)}
            rowKey={keyOf(s.id)}
            section={s}
            first={first}
            naming={naming === s.id}
            selected={selected && s.items.some((i) => i.id === selected) ? selected : null}
            rowKeys={rowKeys}
            leaving={leaving}
            {...h}
          />
        )
      })}
      <div className="cle-as" data-f="as">
        <Button onClick={onAddSection}>
          <Icon name="plus" /> Add a section
        </Button>
        <p className="cle-meta">Ticks crew already made stay on their task. Checks already sent keep the wording crew saw.</p>
      </div>
    </div>
  )
}

/** Brings a task or section just opened into view when part of it is off the screen, without moving the page around it. */
function useKeepInView(list: RefObject<HTMLElement | null>, head: RefObject<HTMLElement | null>, id: string | null) {
  const reduced = useReducedMotion()
  const smooth = useRef(!reduced)
  useLayoutEffect(() => {
    smooth.current = !reduced
  })
  useEffect(() => {
    const el = id && list.current?.querySelector<HTMLElement>(`[data-id="${CSS.escape(id)}"]`)
    if (!el || el.offsetParent === null) return
    const box = scrollerOf(el)
    const page = box === document.scrollingElement
    const b = page ? { top: 0, bottom: window.innerHeight } : box.getBoundingClientRect()
    // On a phone the head is stuck to the top of what scrolls.
    const bar = head.current && box.contains(head.current) ? head.current.offsetHeight : 0
    const r = el.getBoundingClientRect()
    if (r.top >= b.top + bar && r.bottom <= b.bottom) return
    box.scrollTo?.({ top: box.scrollTop + r.top - b.top - bar - 8, behavior: smooth.current ? "smooth" : "auto" })
  }, [list, head, id])
}

const SectionPart = memo(function SectionPart({
  section: s,
  rowKey,
  first,
  naming,
  selected,
  rowKeys,
  leaving,
  onAddItem,
  onSectionChange,
  onMenu,
  onNamed,
  ...h
}: {
  section: EditorSection
  rowKey: string
  /** How many tasks come before this section, for the rise on first paint. */
  first: number
  naming: boolean
  selected: string | null
  rowKeys: ReadonlyMap<string, string>
  leaving: ReadonlySet<string>
} & Handlers) {
  const [draft, setDraft] = useState("")
  const keyOf = (id: string) => rowKeys.get(id) ?? id
  const name = s.nameEn.trim()
  const add = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== "Enter" || e.nativeEvent.isComposing) return
    e.preventDefault()
    const en = draft.trim()
    if (!en) return
    onAddItem(s.id, en)
    setDraft("")
    const box = e.currentTarget
    requestAnimationFrame(() => box.scrollIntoView?.({ block: "nearest" }))
  }

  return (
    <section data-off={s.enabled ? undefined : ""} data-id={s.id} aria-label={name || "New section"}>
      <div className="cle-h" data-f={`h${rowKey}`}>
        <h4>{name || "New section"}</h4>
        <span>{s.enabled ? plural(s.items.length, "task") : "Hidden from crew"}</span>
        <button type="button" className="cle-x" aria-label={`More for ${name || "this section"}`} onClick={(e) => onMenu("section", s.id, e.currentTarget)}>
          <Icon name="more" />
        </button>
      </div>
      {naming ? (
        <SectionNames section={s} rowKey={rowKey} onSectionChange={onSectionChange} onNamed={onNamed} />
      ) : (
        !name && <p className="cle-bad">Name this section and it saves.</p>
      )}
      <ul className="cle-ul">
        {s.items.map((it, i) => (
          <TaskRow
            key={keyOf(it.id)}
            rowKey={keyOf(it.id)}
            item={it}
            index={i}
            nth={first + i}
            sectionId={s.id}
            open={selected === it.id}
            closes={selected !== null}
            leaving={leaving.has(it.id)}
            onMenu={onMenu}
            {...h}
          />
        ))}
      </ul>
      <label className="cle-add" data-f={`a${rowKey}`}>
        <Icon name="plus" />
        <input
          aria-label={`Add a task to ${name || "this section"}`}
          placeholder="Add a task"
          autoComplete="off"
          enterKeyHint="done"
          maxLength={240}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={add}
        />
      </label>
    </section>
  )
})

/** A section's two names, open under its heading; the first takes the focus. */
function SectionNames({ section: s, rowKey, onSectionChange, onNamed }: { section: EditorSection; rowKey: string } & Pick<Handlers, "onSectionChange" | "onNamed">) {
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => box.current?.querySelector<HTMLElement>("textarea")?.focus({ preventScroll: true }), [])
  return (
    <div className="cle-names ckk-in" ref={box} data-f={`n${rowKey}`}>
      <div className="cle-2">
        <Field label="Section name" value={s.nameEn} placeholder="Like Patio" bad={!s.nameEn.trim()} onChange={(nameEn) => onSectionChange(s.id, { nameEn })} />
        <Field label="Spanish name" value={s.nameEs} placeholder="Crew see English until you add it" onChange={(nameEs) => onSectionChange(s.id, { nameEs })} />
      </div>
      <Button className="cle-dark" onClick={onNamed}>
        Done
      </Button>
    </div>
  )
}

const TaskRow = memo(function TaskRow({
  item,
  rowKey,
  index,
  nth,
  sectionId,
  open,
  closes,
  leaving,
  onSelect,
  onItemChange,
  onRemoveItem,
  onMoveItem,
  onMenu,
  onTry,
  say,
}: {
  item: EditorItem
  rowKey: string
  index: number
  nth: number
  sectionId: string
  open: boolean
  /** A task in this section is open: picking a row up closes it, so every row is one line while it moves. */
  closes: boolean
  leaving: boolean
} & Omit<Handlers, "onAddItem" | "onSectionChange" | "onNamed">) {
  const { grip } = useDragList()
  const steps = stepLines(item)
  const name = item.en.trim()
  return (
    <li
      className="cle-t ckk-in"
      style={{ "--i": Math.min(nth, 8) } as CSSProperties}
      data-reorder-row
      data-f={rowKey}
      data-id={item.id}
      data-open={open ? "" : undefined}
      data-leaving={leaving ? "" : undefined}
    >
      <div className="cle-tr">
        <Grip label={name || `task ${index + 1}`} {...grip(index, (from, to) => onMoveItem(sectionId, from, to), closes ? () => onSelect(null) : undefined)} />
        <button type="button" className="cle-nm" aria-expanded={open} onClick={() => onSelect(open ? null : item.id)}>
          <span data-missing={name ? undefined : ""}>{name || "Name this task"}</span>
          {!item.es.trim() && <em className="ckk-warn">No Spanish</em>}
          {steps > 0 && <em>{plural(steps, "step")}</em>}
          {item.photoRequired && (
            <em role="img" aria-label="Photo required" title="Photo required">
              <Icon name="cam" />
            </em>
          )}
        </button>
        <button type="button" className="cle-x" aria-label={`More for ${name || "this task"}`} onClick={(e) => onMenu("task", item.id, e.currentTarget)}>
          <Icon name="more" />
        </button>
      </div>
      {open && (
        <TaskPanel
          key={rowKey}
          item={item}
          say={say}
          onChange={(patch) => onItemChange(item.id, patch)}
          onRemove={() => onRemoveItem(item.id)}
          onClose={() => onSelect(null)}
          onTry={() => onTry(item.id)}
        />
      )}
    </li>
  )
})
