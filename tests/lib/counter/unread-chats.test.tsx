// @vitest-environment jsdom
// The count of crew messages not opened: gone at zero, the newest reading
// wins, and opening a conversation clears it wherever it is drawn.

import { act, render, screen } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"

vi.mock("@/components/counter/shell/intent-link", () => ({ IntentLink: ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href}>{children}</a> }))
vi.mock("@/components/counter", () => ({ useSurfaceHref: () => (h: string) => h }))

import { CrewWroteLine } from "@/app/dashboard/(counter)/overview-crew-line"
import { publishUnread, useUnreadChats, type UnreadCount } from "@/lib/counter/unread-chats"

const latest = { who: "Jose M.", where: "Hollywood · Night", text: "The door isn't sealing", href: "/dashboard/checks?check=st_1~now~EVENING&tab=messages" }
const Badge = ({ server }: { server?: UnreadCount }) => {
  const n = useUnreadChats(server)
  return n > 0 ? <i data-testid="badge">{n}</i> : null
}

describe("crew messages not opened yet", () => {
  it("shows nothing at zero", () => {
    render(<CrewWroteLine crew={{ count: 0, at: 1, latest: null }} />)
    expect(screen.queryByRole("link")).toBeNull()
  })

  it("links straight to the conversation, and clears everywhere once it is read", () => {
    render(
      <>
        <CrewWroteLine crew={{ count: 2, at: 10, latest }} />
        <Badge server={{ count: 2, at: 10 }} />
        <Badge />
      </>,
    )
    expect(screen.getByRole("link").getAttribute("href")).toBe(latest.href)
    expect(screen.getByRole("link").textContent).toContain("New messages from your crew")
    expect(screen.getAllByTestId("badge").map((b) => b.textContent)).toEqual(["2", "2"])
    act(() => publishUnread(0))
    expect(screen.queryByRole("link")).toBeNull()
    expect(screen.queryAllByTestId("badge")).toEqual([])
  })
})
