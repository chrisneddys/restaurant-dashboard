"use client"

import dynamic from "next/dynamic"
import { useEffect, useState } from "react"
import type { EditorItem } from "@/lib/counter/adapters/checks"
import { PhoneSheet } from "@/components/counter/shell/phone-sheet"
import { LoadingBlock } from "@/components/counter/surface/loading-block"

/**
 * Where the picked task opens: a sticky column beside the list on the desk,
 * the bottom sheet on a phone. The task editor itself (TaskPanel) is its own
 * chunk: the list paints without waiting for it, and it is fetched once the
 * page is idle, or when the pointer reaches the list, so the first tap does
 * not wait on the network either.
 */
export const loadTaskPanel = () => import("./task-panel")
const TaskPanel = dynamic(() => loadTaskPanel().then((m) => m.TaskPanel), { loading: () => <LoadingBlock /> })

type Props = {
  item: EditorItem | null
  /** Stays the same for a task across its first save, so the panel isn't redrawn under the owner's typing. */
  itemKey: string | null
  sectionName: string
  onChange: (id: string, patch: Partial<EditorItem>) => void
  onRemove: (id: string) => void
  onClose: () => void
}

/** Fetches the task editor's code shortly after the page is up. */
export function useWarmTaskPanel() {
  useEffect(() => {
    const t = window.setTimeout(() => void loadTaskPanel(), 1200)
    return () => window.clearTimeout(t)
  }, [])
}

export function DeskTaskColumn({ item, itemKey, sectionName, onChange, onRemove, onClose }: Props) {
  return (
    <aside className="ckl-side" aria-label="Task">
      {item ? (
        <div className="ckl-side__in" key={itemKey}>
          <TaskPanel
            item={item}
            sectionName={sectionName}
            onChange={(patch) => onChange(item.id, patch)}
            onRemove={() => onRemove(item.id)}
            onClose={onClose}
          />
        </div>
      ) : (
        <p className="ckl-side__empty">Pick a task to change its name, photo rule, steps and how-to photos.</p>
      )}
    </aside>
  )
}

/**
 * The phone's sheet. It keeps the last task while it slides away, so the
 * sheet does not empty out as it closes.
 */
export function PhoneTaskSheet({ item, itemKey, sectionName, onChange, onRemove, onClose }: Props) {
  const [shown, setShown] = useState<{ item: EditorItem; key: string | null; section: string } | null>(null)
  if (item && (shown?.item !== item || shown.section !== sectionName)) setShown({ item, key: itemKey, section: sectionName })
  const last = item ?? shown?.item ?? null
  return (
    <PhoneSheet open={item !== null} onClose={onClose} title="Edit task" id="ckl-task-sheet">
      {last && (
        <div className="ckl-sheet" key={item ? itemKey : shown?.key}>
          <TaskPanel
            item={last}
            sectionName={item ? sectionName : (shown?.section ?? "")}
            compact
            onChange={(patch) => onChange(last.id, patch)}
            onRemove={() => onRemove(last.id)}
            onClose={onClose}
          />
        </div>
      )}
    </PhoneSheet>
  )
}
