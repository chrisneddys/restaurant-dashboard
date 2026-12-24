"use client"

import { Suspense, use, useEffect, type MouseEvent } from "react"
import { usePathname, useRouter, useSearchParams } from "next/navigation"
import { IntentLink } from "./intent-link"
import { CneMark } from "../brand/cne-mark"
import {
  activePhoneTab,
  isPhoneAskPath,
  PHONE_HOME_HREF,
  PHONE_TABS,
  type PhoneTab,
} from "@/lib/counter/phone-tabs"
import { useUnreadChats, type UnreadCount } from "@/lib/counter/unread-chats"
import { scopeQuery } from "@/lib/counter/url-state"
import { ASK_PHONE_ROUTE, askAddress, askHref } from "@/lib/counter/ask-context"

/**
 * `.mtabs` — the phone's bottom bar: a floating pill with four tabs and the
 * CNE AI key (owner, 2026-12-20; mock-ups C4A0/C4A0L at rest, C4A1 in ask
 * mode, P1Pass for the motion between them).
 *
 * ## At rest
 *
 * Today, Inventory, Invoices and More, each an icon over its word, and at the
 * right the CNE AI key. Ask is not a word tab any more: the key is how a
 * reader reaches it. Every target is at least 48px tall.
 *
 * ## Ask mode comes from the URL
 *
 * On the phone Ask page (`/m/ask` and below, `isPhoneAskPath`) the bar is in
 * ask mode: the tabs fold away to the left, the key slides to the left end,
 * a yellow border and soft ring come up around the pill, and
 * `<div id="m-ask-slot">` — empty, always rendered, inert and transparent at
 * rest — fills the space right of the key. The Ask page portals its text
 * field, mic and send button into that slot; this file renders nothing in it.
 *
 * Because this bar is mounted by the phone LAYOUT, it survives the navigation
 * to and from Ask, so the change is a CSS transition on the same elements
 * rather than one bar replacing another. Everything that moves moves by
 * `translate`/`opacity` only (DESIGN.md motion rule 6), and the durations are
 * `--ct-dur-*` tokens that reduced motion zeroes.
 *
 * ## The key
 *
 * At rest it is a link to Ask carrying the window and store, like the tabs.
 * In ask mode it closes Ask: back to the page the reader came from, which is
 * remembered in `sessionStorage` on every non-Ask page this bar is drawn on
 * (so it also survives the hop from a desk page's bar to the phone's), and
 * Today when Ask was opened with nothing behind it. Its `href` is always the
 * Today fallback, so a middle-click or a script-less tap still goes
 * somewhere sensible.
 *
 * ## The window travels
 *
 * Tab links carry the current window and store (`scopeQuery`). Every Counter
 * figure is a claim about a window, and a bar that dropped `?range=` would
 * silently reset the range each time a reader moved between Today and
 * Invoices — the same defect as note 42 ("a range that only changes the label
 * is a lie"), one level up. A page's own picks — a search, a filter, the open
 * check — stay on that page: carrying `?q=` onto Ask made Ask send it as a
 * question.
 */

/** `sessionStorage` key for the page Ask was opened from. */
export const ASK_FROM_KEY = "ct.ask.from"

/**
 * `unread` is the crew messages not opened yet, counted on More, where Store
 * checks is. The phone layout hands over a promise it did not wait for, so the
 * bar is on screen first and the count drops in.
 */
export function MTabs({ unread }: { unread?: UnreadCount | Promise<UnreadCount> }) {
  const pathname = usePathname() ?? "/m"
  const searchParams = useSearchParams()
  const router = useRouter()
  const search = searchParams?.toString() ?? ""
  const asking = isPhoneAskPath(pathname)
  // On a desk page (see `AppShell`'s `.ct-deskbar`) the tab is the one its
  // phone twin would light: `/dashboard/count/setup` is Count, not Today.
  const active = activePhoneTab(pathname.replace(/^\/dashboard(?=\/|$)/, "/m"))
  const qs = scopeQuery(new URLSearchParams(search))
  const withScope = (href: string) => (qs ? `${href}?${qs}` : href)
  // Ask opens knowing the page it came from, its store, its dates and the
  // record on it, so "what was on this one?" has something to point at.
  const leaving = new URLSearchParams(search)
  const toAsk = askHref({ question: "", params: leaving, origin: askAddress(pathname, leaving), route: ASK_PHONE_ROUTE })
  const here = search ? `${pathname}?${search}` : pathname

  // Remember the page under Ask, so closing Ask goes back to it.
  useEffect(() => {
    if (asking) return
    try {
      sessionStorage.setItem(ASK_FROM_KEY, here)
    } catch {
      // Private mode or storage off: the key falls back to Today.
    }
  }, [asking, here])

  const closeAsk = (e: MouseEvent<HTMLAnchorElement>) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
    let from: string | null = null
    try {
      from = sessionStorage.getItem(ASK_FROM_KEY)
    } catch {
      from = null
    }
    // Only a same-app path; never back into Ask itself.
    if (!from || !from.startsWith("/") || from.startsWith("//") || isPhoneAskPath(from.split("?")[0])) return
    e.preventDefault()
    router.push(from)
  }

  /*
   * THE TOKEN ROOT TRAVELS WITH THE BAR, and that is not decoration.
   *
   * `.mtabs` reads Counter aliases (`--surface`, `--line`, `--ink`…), which
   * the alias layer declares only on a Counter root. This bar is mounted by
   * `src/app/(mobile)/m/layout.tsx`, the bare frame shared with routes that
   * are not Counter pages, and `tests/styles/token-parity.test.ts` requires
   * that no file which can open a Counter root carries any of the old design.
   * Owning the root here keeps that true. The wrapper holds nothing but a
   * fixed element, so it takes no space in the flow.
   */
  return (
    <div className="ct-root ct-phone">
      <nav className="mtabs" aria-label="Primary" data-ask={asking ? "" : undefined}>
        <div className="mtabs__tabs" inert={asking}>
          {PHONE_TABS.map((tab) => (
            <MTab key={tab.id} tab={tab} on={tab.id === active} href={withScope(tab.href)} unread={tab.id === "more" ? unread : undefined} />
          ))}
        </div>
        <IntentLink
          className="mtabs__key"
          warm={!asking}
          href={asking ? withScope(PHONE_HOME_HREF) : toAsk}
          aria-label={asking ? "Close CNE AI" : "Ask CNE AI"}
          onClick={asking ? closeAsk : undefined}
        >
          {asking ? (
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" aria-hidden="true">
              <path d="M6 6l12 12M18 6L6 18" />
            </svg>
          ) : (
            <CneMark height={24} />
          )}
        </IntentLink>
        {/* The Ask page portals its field, mic and send button in here. */}
        <div id="m-ask-slot" className="mtabs__slot" inert={!asking} />
      </nav>
    </div>
  )
}

function UnreadOnTab({ unread }: { unread: UnreadCount | Promise<UnreadCount> }) {
  const n = useUnreadChats("then" in unread ? use(unread) : unread)
  return n > 0 ? (
    <span className="ct-count mtab__count" aria-label={`${n} new from crew`}>
      {n}
    </span>
  ) : null
}

function MTab({ tab, on, href, unread }: { tab: PhoneTab; on: boolean; href: string; unread?: UnreadCount | Promise<UnreadCount> }) {
  // `aria-current` is the only active marker: the ink label in
  // `counter-components.css` keys on it, so what a reader sees and what a
  // screen reader hears come from the same attribute.
  return (
    <IntentLink className="mtab" warm={!on} href={href} aria-current={on ? "page" : undefined}>
      <TabIcon icon={tab.icon} />
      <span>{tab.label}</span>
      {unread && (
        <Suspense fallback={null}>
          <UnreadOnTab unread={unread} />
        </Suspense>
      )}
    </IntentLink>
  )
}

/** The four glyphs of the approved bar, 20px, drawn in the label's colour. */
function TabIcon({ icon }: { icon: PhoneTab["icon"] }) {
  const common = {
    "aria-hidden": true,
    width: 20,
    height: 20,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeLinecap: "round",
    strokeLinejoin: "round",
  } as const
  switch (icon) {
    case "grid":
      return (
        <svg {...common} strokeWidth={2}>
          <rect x="4" y="4" width="7" height="7" rx="1.5" />
          <rect x="13" y="4" width="7" height="7" rx="1.5" />
          <rect x="4" y="13" width="7" height="7" rx="1.5" />
          <rect x="13" y="13" width="7" height="7" rx="1.5" />
        </svg>
      )
    case "box":
      return (
        <svg {...common} strokeWidth={2}>
          <path d="M4 8l8-4 8 4v8l-8 4-8-4zM4 8l8 4 8-4M12 12v8" />
        </svg>
      )
    case "doc":
      return (
        <svg {...common} strokeWidth={2}>
          <path d="M7 3h8l4 4v14H7zM10 12h6M10 16h6" />
        </svg>
      )
    case "more":
      return (
        <svg {...common} strokeWidth={2.6}>
          <path d="M5 12h.01M12 12h.01M19 12h.01" />
        </svg>
      )
  }
}
