"use client"

import dynamic from "next/dynamic"
import { useLayoutEffect, useRef } from "react"
import { LoadingBlock } from "@/components/counter"
import { Count, Tabs } from "@/components/counter/ui"
import type { TodayData } from "@/lib/counter/adapters/checks"
import { Ring } from "./check-list"
import { CheckTasks, type Jump } from "./check-tasks"
import { Icon } from "./icons"
import { StoreMenu } from "./store-tools"
import type { Chats } from "./use-chats"
import { countOf, headWords, slideIn, taskSections, type Picked, type Tab } from "./view"

const loadChat = () => import("./check-chat")
const loadRecord = () => import("./check-record")
/** The tabs that are not in the first load, fetched ahead so the first tap on one is instant. */
export const loadTabs = () => Promise.all([loadChat(), loadRecord()])
const CheckChat = dynamic(() => loadChat().then((m) => m.CheckChat), { loading: () => <LoadingBlock /> })
const CheckPhotos = dynamic(() => loadRecord().then((m) => m.CheckPhotos), { loading: () => <LoadingBlock /> })
const CheckActivity = dynamic(() => loadRecord().then((m) => m.CheckActivity), { loading: () => <LoadingBlock /> })

const TAB_LABELS: Array<[Tab, string]> = [
  ["tasks", "Tasks"],
  ["messages", "Messages"],
  ["photos", "Photos"],
  ["activity", "Activity"],
]

/** The picked check: who is on it, and its tasks, messages, photos and log as tabs. */
export function CheckCard({
  picked,
  data,
  chats,
  tab,
  jump,
  sheet,
  onTab,
  onFind,
  onDays,
  onBack,
}: {
  picked: Picked
  data: TodayData
  chats: Chats
  tab: Tab
  jump: Jump | null
  sheet: boolean
  onTab: (t: Tab) => void
  onFind: (itemId: string, day: string) => void
  onDays: () => void
  onBack?: () => void
}) {
  const { cell, name, label, store, kind } = picked
  const chat = chats.chatOf(store.id, kind)
  const n = countOf(cell, taskSections(cell, chat))
  const id = `${store.id}:${kind}`
  const pane = useRef<HTMLDivElement>(null)
  const at = TAB_LABELS.findIndex(([k]) => k === tab)
  const was = useRef({ at, id, day: cell.day })
  // A tab comes in from the side it is on; another check or day rises.
  useLayoutEffect(() => {
    const from = was.current
    if (from.at === at && from.id === id && from.day === cell.day) return
    const sideways = from.id === id && from.day === cell.day ? Math.sign(at - from.at) * 18 : 0
    slideIn(pane.current, sideways, sideways === 0 ? 8 : 0)
    was.current = { at, id, day: cell.day }
  }, [at, id, cell.day])
  return (
    <>
      <header className="cks-head">
        {onBack ? (
          <button type="button" className="cks-back" onClick={onBack}>
            <Icon name="back" />
            Back
          </button>
        ) : (
          <Ring cell={cell} n={n} />
        )}
        <div className="cks-head__t">
          <h3>
            {name} · {label}
          </h3>
          <p>{headWords(cell, n)}</p>
        </div>
        {cell.live && (
          <b className="cks-head__n">
            {n.done} of {n.total}
          </b>
        )}
        <StoreMenu picked={picked} today={data.day} onDays={onDays} />
      </header>
      <Tabs
        label={`${name} ${label}`}
        active={tab}
        onSelect={(k) => onTab(k as Tab)}
        items={TAB_LABELS.map(([key, text]) => ({ key, label: text, badge: key === "messages" ? <Count n={chat.unread} /> : undefined }))}
      />
      <div className="cks-pane" ref={pane}>
        {tab === "tasks" && <CheckTasks key={`${id}:${cell.day}`} picked={picked} today={data.day} chats={chats} jump={jump} />}
        {tab === "messages" && (
          <CheckChat
            key={id}
            picked={picked}
            today={data.day}
            chats={chats}
            sheet={sheet}
            onFind={onFind}
            onTasks={() => onTab("tasks")}
          />
        )}
        {tab === "photos" && <CheckPhotos key={`${id}:${cell.day}`} picked={picked} />}
        {tab === "activity" && <CheckActivity key={`${id}:${cell.day}`} picked={picked} />}
      </div>
    </>
  )
}
