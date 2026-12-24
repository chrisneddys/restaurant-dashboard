"use client"

import { useMemo, useState } from "react"
import { kindName, type HistoryChats } from "@/lib/checks/history-view"
import type { CheckKindName } from "@/lib/checks/time"
import { CheckChat } from "../today/check-chat"
import { useChats, useCheckChanges } from "../today/use-chats"
import { chatsKey } from "./keys"
import { TryAgain } from "./lists"
import { useRemote } from "./remote"
import { PanelSkeleton } from "./skeleton"

type Props = {
  account: string
  today: string
  storeId: string
  store: string
  kind: CheckKindName
  day: string
  /** On a phone the composer's menu comes up from the foot of the screen. */
  sheet: boolean
  onFind: (itemId: string, day: string) => void
  onTasks: () => void
}

/**
 * The check's conversation, the same one Today shows: one per store and check,
 * carried on from day to day. Read when the tab is opened, and again each time,
 * with the last copy on screen meanwhile.
 */
export function Messages(props: Props) {
  const got = useRemote<HistoryChats>(chatsKey(props.account, props.storeId, props.kind), undefined, { maxAge: 0 })
  // The copy kept from an earlier look is shown, but only a new one counts as news.
  const [kept] = useState(got.data?.asOf)
  if (got.failed) return <TryAgain onRetry={got.retry}>The messages did not load.</TryAgain>
  return got.data ? <Chat {...props} got={got.data} fresh={got.data.asOf !== kept} /> : <PanelSkeleton />
}

function Chat({ got, fresh, today, storeId, store, kind, day, sheet, onFind, onTasks }: Props & { got: HistoryChats; fresh: boolean }) {
  const source = useMemo(() => ({ stores: [{ chats: got.chats }] }), [got])
  const chats = useChats(source, fresh)
  useCheckChanges(() => void chats.refresh(), true)
  return (
    <CheckChat
      key={`${storeId}:${kind}`}
      picked={{ store: { id: storeId, week: [], writesTo: [got.to] }, name: store, label: kindName(kind), index: 0, kind, day }}
      today={today}
      chats={chats}
      sheet={sheet}
      onFind={onFind}
      onTasks={onTasks}
    />
  )
}
