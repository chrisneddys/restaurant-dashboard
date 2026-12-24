"use client"

import { shortStoreName } from "@/lib/checks/names"
import dynamic from "next/dynamic"
import { useState } from "react"
import type { ChecklistsData } from "@/lib/counter/adapters/checks"
import { PageTabs } from "@/components/counter/ui"
import { StorePicker } from "../checks-head"
import { CheckCards } from "./check-cards"
import { counts } from "./draft"
import { SaveStatusLine } from "./save-status"
import { TaskList } from "./task-list"
import { DeskTaskColumn, loadTaskPanel, PhoneTaskSheet, useWarmTaskPanel } from "./task-side"
import { useChecklistEditor } from "./use-editor"
import { LoadingBlock } from "@/components/counter/surface/loading-block"

// Hours & days is the second tab: its code stays out of the first load.
const HoursTab = dynamic(() => import("./hours-tab").then((m) => m.HoursTab), { loading: () => <LoadingBlock /> })

// So does Copy to other stores, fetched when the button is pointed at.
const loadCopyDialog = () => import("./copy-dialog")
const CopyDialog = dynamic(() => loadCopyDialog().then((m) => m.CopyDialog))

/**
 * One store's checklists: pick Morning or Night, then its Tasks (sections of
 * one-line tasks; the picked one opens beside the list, or in a sheet on a
 * phone) or its Hours & days. Every change saves by itself.
 */
export function Editor({ data, phone = false }: { data: ChecklistsData; phone?: boolean }) {
  const ed = useChecklistEditor(data)
  const [copying, setCopying] = useState(false)
  useWarmTaskPanel()
  const t = ed.template
  if (!t) return <p className="ck-meta">No checks set up for this store.</p>

  const kinds = data.templates.map((x) => x.kind)
  const others = data.stores.filter((s) => s.id !== data.store.id)
  let item = null
  let sectionName = ""
  for (const s of t.sections) {
    const hit = s.items.find((i) => i.id === ed.selected)
    if (hit) {
      item = hit
      sectionName = s.nameEn
    }
  }
  const itemKey = item ? (ed.rowKeys.get(item.id) ?? item.id) : null
  const c = counts(t)
  const side = {
    item,
    itemKey,
    sectionName,
    onChange: ed.onItemChange,
    onRemove: ed.onRemoveItem,
    onClose: () => ed.onSelect(null),
  }

  const tasks = (
    <div className="ckl-work">
      <TaskList
        template={t}
        selected={ed.selected}
        rowKeys={ed.rowKeys}
        leaving={ed.leaving}
        sectionNote={ed.sectionNote}
        onSelect={ed.onSelect}
        onMoveItem={ed.onMoveItem}
        onMoveSection={ed.onMoveSection}
        onAddItem={ed.onAddItem}
        onSectionChange={ed.onSectionChange}
        onRemoveSection={ed.onRemoveSection}
        onAddSection={ed.onAddSection}
        onWarm={warmPanel}
      />
      {phone ? <PhoneTaskSheet {...side} /> : <DeskTaskColumn {...side} />}
    </div>
  )

  return (
    <div className="ckl" data-phone={phone ? "" : undefined}>
      <div className="ckl-bar">
        <StorePicker stores={data.stores} current={data.store.id} path="/dashboard/checks/checklists" />
        <div className="ckl-bar__end">
          <SaveStatusLine status={ed.status} onRetry={ed.retry} phone={phone} />
          {others.length > 0 && (
            <button type="button" className="btn" onPointerEnter={warmCopy} onFocus={warmCopy} onClick={() => setCopying(true)}>
              Copy to other stores
            </button>
          )}
        </div>
      </div>
      <CheckCards
        drafts={ed.drafts}
        kinds={kinds}
        kind={ed.kind}
        storeName={shortStoreName(data.store.name)}
        phone={phone}
        onPick={ed.pickKind}
        onToggle={(k) => ed.editKind(k, (d) => ({ ...d, enabled: !d.enabled }))}
      />
      <PageTabs
        label={`${t.label} checklist`}
        tabs={[
          { key: "tasks", label: "Tasks", content: tasks },
          { key: "hours", label: "Hours & days", content: <HoursTab t={t} storeName={shortStoreName(data.store.name)} onEdit={ed.edit} /> },
        ]}
      />
      {copying ? (
        <CopyDialog
          storeName={shortStoreName(data.store.name)}
          label={t.label}
          others={others}
          tasks={c.tasks}
          steps={c.steps}
          onCopy={ed.copyTo}
          onClose={() => setCopying(false)}
        />
      ) : null}
    </div>
  )
}

const warmPanel = () => void loadTaskPanel()
const warmCopy = () => void loadCopyDialog()
