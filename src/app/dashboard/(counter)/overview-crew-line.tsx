"use client"

import { useSurfaceHref } from "@/components/counter"
import { IntentLink } from "@/components/counter/shell/intent-link"
import { Count } from "@/components/counter/ui"
import type { CrewWrote } from "@/lib/counter/adapters/unread-chats"
import { useUnreadChats } from "@/lib/counter/unread-chats"

/** One line on Overview when crew wrote something new, straight to that conversation. Nothing when it is all read. */
export function CrewWroteLine({ crew }: { crew: CrewWrote }) {
  const href = useSurfaceHref()
  const n = useUnreadChats(crew)
  if (n === 0 || !crew.latest) return null
  const { who, where, text, href: to } = crew.latest
  return (
    <IntentLink className="cks-line" href={href(to)}>
      <Count n={n} />
      <span>
        <b>{n === 1 ? "New message from your crew" : "New messages from your crew"}</b>
        <small>
          {who} · {where}: {text}
        </small>
      </span>
      <b>Open</b>
    </IntentLink>
  )
}
