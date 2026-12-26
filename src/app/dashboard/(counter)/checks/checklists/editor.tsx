"use client"

import dynamic from "next/dynamic"
import { useSearchParams } from "next/navigation"
import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from "react"
import { useUrlParam } from "@/components/counter/keep/use-url-param"
import { LoadingBlock } from "@/components/counter/surface/loading-block"
import { Answer, Tabs } from "@/components/counter/ui"
import { listKey } from "@/lib/checks/list-key"
import type { ChecklistsData, EditorTemplate } from "@/lib/counter/adapters/checks-checklists"
import { Icon, Split, useSay } from "../kit"
import { CheckList } from "./check-list"
import { counts, plural } from "./draft"
import { label12 } from "./hours-model"
import type { MenuAt, MenuItem } from "./row-menu"
import { SaveProblem, SaveStatusLine } from "./save-status"
import { useChecklistEditor } from "./use-editor"

const loadTasks = () => import("./task-list")
const loadMenu = () => import("./row-menu")
const TaskList = dynamic(() => loadTasks().then((m) => m.TaskList), { loading: () => <LoadingBlock /> })
const RowMenu = dynamic(() => loadMenu().then((m) => m.RowMenu), { ssr: false })
const RepeatList = dynamic(() => import("./repeat-list").then((m) => m.RepeatList), { loading: () => <LoadingBlock /> })
const loadHours = () => import("./hours-tab")
const loadCrew = () => import("./crew-view")
const HoursTab = dynamic(() => loadHours().then((m) => m.HoursTab), { loading: () => <LoadingBlock /> })
const CrewView = dynamic(() => loadCrew().then((m) => m.CrewView), { loading: () => <LoadingBlock /> })
const CopySheet = dynamic(() => import("./copy-sheet").then((m) => m.CopySheet), { ssr: false })
const PasteTasks = dynamic(() => import("./paste-tasks").then((m) => m.PasteTasks), { ssr: false })

const TABS = [
  { key: "tasks", label: "Tasks" },
  { key: "hours", label: "Hours & days" },
  { key: "crew", label: "Crew’s view" },
]
const menuAt = (el: Element): MenuAt => {
  const r = el.getBoundingClientRect()
  return { top: r.top, bottom: r.bottom, right: window.innerWidth - r.right }
}
const IDLE = { kind: "idle" } as const

type Menu = { what: "head" | "task" | "section"; id: string; at: MenuAt }

/** What a link from another page points at: `store` alone, or with `kind` (and `item`) the list and the task to open. */
function linkedTo(data: ChecklistsData, params: { get: (k: string) => string | null }) {
  const kind = params.get("kind")
  const list = kind === "EVENING" || kind === "MORNING" ? data.lists.find((l) => l.key === listKey(params.get("store") ?? "", kind)) : undefined
  const item = params.get("item")
  const task = item ? list?.sections.flatMap((s) => s.items).find((i) => i.id === item || i.en === item) : undefined
  return { key: list?.key ?? null, task: task?.id ?? null }
}

/**
 * Every store's lists on the left with a switch each, the picked one beside
 * it (over the page on a phone): its tasks, its hours, and what crew see.
 * All of them are already here, so moving between them asks nothing of the
 * server. The address keeps the list and the tab.
 */
export function Editor({ data, phone }: { data: ChecklistsData; phone: boolean }) {
  const params = useSearchParams()
  const store = params.get("store")
  const [linked] = useState(() => linkedTo(data, params))
  const [list, setList] = useUrlParam("list")
  const [tab, setTab] = useUrlParam("tab", "tasks")
  /** Phone: Back was pressed, so the list a link opened stays closed. */
  const [left, setLeft] = useState(false)
  const known = (k: string | null) => data.lists.some((l) => l.key === k)
  const asked = known(list) ? list : left ? null : linked.key
  const key = asked ?? data.lists.find((l) => l.storeId === store)?.key ?? data.lists[0].key

  const { say, fail, bar } = useSay()
  const ed = useChecklistEditor(data, key, { say, fail }, linked.task)
  const { onSelect, onNamed, naming, setNaming } = useNaming(ed.onSelect)
  const [menu, setMenu] = useState<Menu | null>(null)
  const [sheet, setSheet] = useState<"copy" | "paste" | null>(null)
  /** The task to show first in the crew's view. */
  const [tryOut, setTryOut] = useState<string | null>(null)
  const head = useRef<HTMLDivElement>(null)
  const pane = useRef<HTMLDivElement>(null)

  const t = ed.drafts[key]
  const lists = useMemo(() => data.lists.map((l) => ed.drafts[l.key]), [data.lists, ed.drafts])
  const status = ed.status[key] ?? IDLE
  const others = lists.filter((l) => l.kind === t.kind && l.storeId !== t.storeId)
  const open = phone && asked !== null

  const toTop = () => {
    const box = pane.current?.closest(".ckp-view__body") ?? pane.current
    if (box && box.scrollTop > 0) box.scrollTop = 0
  }
  const pick = (k: string) => {
    if (k !== key) {
      onSelect(null)
      setTryOut(null)
      toTop()
    }
    setLeft(false)
    setList(k)
  }
  const close = () => {
    setLeft(true)
    setList("")
    setMenu(null)
    setSheet(null)
    onSelect(null)
  }
  const toTab = (k: string) => {
    if (k === tab) return
    setTryOut(null)
    toTop()
    setTab(k)
  }
  const tryTask = useCallback(
    (id: string) => {
      setTryOut(id)
      setTab("crew")
    },
    [setTab],
  )
  const openTask = (id: string) => {
    setTab("tasks")
    ed.onSelect(id)
  }

  // The store picked in the top bar changed: show that store, not the list kept in the address.
  const follow = useEffectEvent((s: string) => {
    if (known(list) && !list.startsWith(`${s}-`)) setList("")
  })
  const was = useRef(store)
  useEffect(() => {
    if (store === was.current) return
    was.current = store
    if (store) follow(store)
  }, [store])

  // A save brings the page's own address back without the list and tab picked since: they go in again.
  const keepAddress = useEffectEvent(() => {
    const now = new URLSearchParams(window.location.search)
    if (list && now.get("list") !== list) setList(list)
    if (tab !== "tasks" && now.get("tab") !== tab) setTab(tab)
  })
  useEffect(() => keepAddress(), [data, ed.status])

  // A phone shows the lists first, so the task list behind them is fetched at
  // once; the ⋯ menu, the other two tabs and the open task once the page has settled.
  useEffect(() => {
    void loadTasks()
    const w = setTimeout(() => {
      void loadTasks().then((m) => m.loadTaskPanel())
      void loadMenu()
      void loadHours()
      void loadCrew()
    }, 1200)
    return () => clearTimeout(w)
  }, [])

  const onMenu = useCallback((what: "task" | "section", id: string, el: Element) => setMenu({ what, id, at: menuAt(el) }), [])
  const addSection = () => setNaming(ed.onAddSection())

  const body = (
    <>
      <div className="cle-top" ref={head}>
        <div className="ckk-head">
          <div>
            <b>
              {t.storeName} · {t.label}
            </b>
            <small>{t.enabled ? `${plural(counts(t).tasks, "task")}, closes ${label12(t.dueAtMin)}` : "Off, crew don’t see it"}</small>
          </div>
          <SaveStatusLine status={status} />
          <button type="button" className="cle-x" aria-label="More for this check" onClick={(e) => setMenu({ what: "head", id: "", at: menuAt(e.currentTarget) })}>
            <Icon name="more" />
          </button>
        </div>
        <Tabs label="What to change" items={TABS} active={tab} onSelect={toTab} />
        <SaveProblem status={status} onRetry={ed.retry} />
      </div>
      <div
        className={`ckk-scroll cle-body${tab === "crew" ? " cle-body--crew" : ""}`}
        ref={pane}
        onKeyDown={(e) => {
          if (e.key === "Escape" && ed.selected && !phone) onSelect(null)
        }}
      >
        <div key={key} className="ckk-in" hidden={tab === "hours" || tab === "crew"}>
          <TaskList
            template={t}
            selected={ed.selected}
            naming={naming}
            rowKeys={ed.rowKeys}
            leaving={ed.leaving}
            head={head}
            onAddSection={addSection}
            onTurnOn={() => void ed.onToggle(key)}
            onSelect={onSelect}
            onItemChange={ed.onItemChange}
            onRemoveItem={ed.onRemoveItem}
            onMoveItem={ed.onMoveItem}
            onAddItem={ed.onAddItem}
            onSectionChange={ed.onSectionChange}
            onMenu={onMenu}
            onNamed={onNamed}
            onTry={tryTask}
            say={say}
          />
          <RepeatList template={t} repeats={data.repeats.filter((r) => r.storeId === t.storeId && r.kind === t.kind)} today={data.today} phone={phone} say={say} />
        </div>
        {tab === "hours" && (
          <div key={`${key}h`} className="ckk-in">
            <HoursTab template={t} today={data.today} phone={phone} onEdit={ed.edit} />
          </div>
        )}
        {tab === "crew" && (
          <div key={`${key}c`} className="ckk-in">
            <CrewView template={t} first={tryOut} phone={phone} onItemChange={ed.onItemChange} onOpen={openTask} />
          </div>
        )}
      </div>
    </>
  )

  const on = lists.filter((l) => l.enabled).length
  return (
    <div className="cle">
      <Answer>
        <b>{on === lists.length ? `All ${on} checks are on.` : `${on} of ${lists.length} checks are on.`}</b> Crew see your changes right away.
      </Answer>
      <Split
        narrow
        list={<CheckList stores={data.stores} lists={lists} status={ed.status} current={phone ? null : key} onPick={pick} onToggle={(k) => void ed.onToggle(k)} />}
        open={open}
        title={`${t.storeName} ${t.label}`}
        onClose={close}
      >
        {body}
        {open && bar}
      </Split>
      {!open && bar}
      {menu && (
        <RowMenu
          label={menu.what === "head" ? "This check" : menu.what === "task" ? "This task" : "This section"}
          at={menu.at}
          phone={phone}
          items={menuItems(menu)}
          onClose={() => setMenu(null)}
        />
      )}
      {sheet === "copy" && <CopySheet from={t} others={others} phone={phone} onCopy={ed.copyTo} onClose={() => setSheet(null)} />}
      {sheet === "paste" && <PasteTasks template={t} phone={phone} onAdd={ed.onPasteTasks} onClose={() => setSheet(null)} />}
    </div>
  )

  function menuItems(m: Menu): MenuItem[] {
    if (m.what === "head") {
      return [
        ...(others.length > 0 ? [{ key: "copy", icon: "copy", text: "Copy to other stores", onPick: () => setSheet("copy") } as const] : []),
        { key: "paste", icon: "list", text: "Paste tasks", onPick: () => setSheet("paste") },
        { key: "crew", icon: "eye", text: "See what crew see", onPick: () => toTab("crew") },
        { key: "power", icon: "power", text: t.enabled ? "Turn off at this store" : "Turn on at this store", onPick: () => void ed.onToggle(key) },
      ]
    }
    return m.what === "task" ? taskMenu(t, m.id) : sectionMenu(t, m.id)
  }

  function taskMenu(t: EditorTemplate, id: string): MenuItem[] {
    const s = t.sections.find((x) => x.items.some((i) => i.id === id))
    if (!s) return []
    const i = s.items.findIndex((x) => x.id === id)
    return [
      { key: "open", icon: "pen", text: "Change", onPick: () => onSelect(id) },
      ...(i > 0 ? [{ key: "up", icon: "up", text: "Move up", onPick: () => ed.onMoveItem(s.id, i, i - 1) } as const] : []),
      ...(i < s.items.length - 1 ? [{ key: "down", icon: "down", text: "Move down", onPick: () => ed.onMoveItem(s.id, i, i + 1) } as const] : []),
      ...t.sections
        .filter((x) => x.id !== s.id)
        .map((x) => ({ key: x.id, icon: "right", text: `Move to ${x.nameEn || "New section"}`, onPick: () => ed.onMoveTo(id, x.id) }) as const),
      { key: "rm", icon: "bin", text: "Remove", bad: true, onPick: () => ed.onRemoveItem(id) },
    ]
  }

  function sectionMenu(t: EditorTemplate, id: string): MenuItem[] {
    const i = t.sections.findIndex((x) => x.id === id)
    const s = t.sections[i]
    if (!s) return []
    return [
      { key: "name", icon: "pen", text: "Rename", onPick: () => setNaming(id) },
      ...(i > 0 ? [{ key: "up", icon: "up", text: "Move up", onPick: () => ed.onMoveSection(i, i - 1) } as const] : []),
      ...(i < t.sections.length - 1 ? [{ key: "down", icon: "down", text: "Move down", onPick: () => ed.onMoveSection(i, i + 1) } as const] : []),
      { key: "hide", icon: "eye", text: s.enabled ? "Hide from crew" : "Show to crew", hint: s.enabled ? "Stays saved for later" : undefined, onPick: () => ed.onSectionChange(id, { enabled: !s.enabled }) },
      ...(t.sections.length > 1
        ? [{ key: "rm", icon: "bin", text: "Remove section", hint: `${plural(s.items.length, "task")} ${s.items.length === 1 ? "goes" : "go"} with it`, bad: true, onPick: () => void ed.onRemoveSection(id) } as const]
        : []),
    ]
  }
}

/** One thing open at a time: opening a task closes the section names, and the other way round. */
function useNaming(select: (id: string | null) => void) {
  const [naming, setNamingTo] = useState<string | null>(null)
  const onSelect = useCallback(
    (id: string | null) => {
      if (id) setNamingTo(null)
      select(id)
    },
    [select],
  )
  const setNaming = useCallback(
    (id: string) => {
      select(null)
      setNamingTo(id)
    },
    [select],
  )
  const onNamed = useCallback(() => setNamingTo(null), [])
  return { naming, setNaming, onNamed, onSelect }
}
