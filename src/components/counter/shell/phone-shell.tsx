"use client"

import { RevealOrder, revealKeyFor } from "@/components/counter/surface/reveal-order"
import { Suspense, use, useCallback, useEffect, useMemo, useState, useTransition, type ReactNode } from "react"
import { IntentLink as Link } from "@/components/counter/shell/intent-link"
import { usePathname, useRouter, useSearchParams } from "next/navigation"
import { MTop, type MTopProps } from "./m-top"
import { MDateSheet } from "./m-date-sheet"
import { PageChromeContext, type PageChrome } from "./page-chrome"
import { CounterTransitionContext, type CounterTransition } from "./counter-transition"
import { confirmLeave } from "../keep/use-leave-guard"
import { useKeepPlace } from "./use-keep-place"
import type { SwitchableStore } from "./store-switcher"
import { readCounterParams, writeCounterParams } from "@/lib/counter/url-state"
import { askAddress, askHref, ASK_PHONE_ROUTE } from "@/lib/counter/ask-context"
import { hasStoreBar, hasStorePick, hasWindow, ownsPhoneHead, phoneTrail, storeScopeHref } from "@/lib/counter/route-shape"
import type { ComparisonId, DateRange, PresetId } from "@/lib/counter/date-range"

/**
 * The phone's chrome, and the counterpart of `AppShell` on the surface a phone
 * actually renders (`src/proxy.ts` redirects `/dashboard` to `/m` on a
 * phone user agent, so this — not the desk island — is what
 * `npm run fidelity`'s `fidelity-mobile` project measures).
 *
 * `.ct-root` and `.ct-phone` sit ONE ELEMENT ABOVE `.mscroll`, so that `.mtop`
 * is inside them too. This is `.pframe`'s own arrangement: the prototype's
 * token root wraps the top chrome, the scroll region and the sheets, and is
 * none of them. `.mtop` reads `--chrome` and `--line`, which the alias layer
 * declares only on a Counter root.
 *
 * `.ct-root` is what makes every ported rule below live — it is the alias
 * layer's own selector and the element `container-name: fr` sits on.
 * `.ct-phone` is `.pframe`'s type scale, a step larger than the desk's at
 * every step because a phone is held closer and the column is 316px wide;
 * worn WITH `.ct-root`, never instead of it.
 *
 * ---------------------------------------------------------------------------
 * WHY THIS IS A LAYOUT NOW
 * ---------------------------------------------------------------------------
 *
 * Every phone Counter island used to open with this same three-element frame,
 * so a tab change destroyed and rebuilt `.mtop`, its store sheet and its date
 * sheet. `src/app/(mobile)/m/(counter)/layout.tsx` mounts it once instead.
 *
 * The route group is not decoration: `src/app/(mobile)/m/layout.tsx` is shared
 * with a dozen editorial `/m` pages that have their own toolbar, and
 * `counter-phone-overview-client.tsx` said so — "it moves to the shell the day
 * the shell is Counter." A `(counter)` group is that shell, wrapping the four
 * Counter routes and nothing else.
 *
 * Both controls write the SAME three parameters the desk writes, through the
 * same `writeCounterParams`. What is page-specific comes off the ROUTE
 * (`route-shape.ts`: the back trail, whether there is a window at all, where
 * picking a store goes) so it is right on the first paint, or through
 * `PageChromeContext` for the two things only a page's data knows.
 */
export function PhoneShell({
  stores,
  today,
  children,
}: {
  /**
   * The store list, or a promise of it. The layout passes the promise so the
   * frame paints before the database answers (see
   * `src/app/(mobile)/m/(counter)/layout.tsx`); only the store button waits.
   */
  stores: SwitchableStore[] | Promise<SwitchableStore[]>
  today?: Date
  children: ReactNode
}) {
  const pathname = usePathname()
  useKeepPlace(true)
  const searchParams = useSearchParams()
  const revealKey = revealKeyFor(pathname, searchParams)
  const router = useRouter()
  // The ONE transition for this surface — see `counter-transition.tsx`. Every
  // control on the phone (the date sheet AND the store picker) writes through
  // this shell's own `push`, so there is only ever one `pending` to share.
  const [pending, startTransition] = useTransition()

  const resolvedToday = useMemo(() => today ?? new Date(), [today])
  const params = useMemo(
    () => new URLSearchParams(searchParams?.toString() ?? ""),
    [searchParams],
  )
  const { presetId, comparisonId, range, storeId } = useMemo(
    () => readCounterParams(params, resolvedToday),
    [params, resolvedToday],
  )

  /**
   * Every control here goes through this, exactly as the desk's do.
   * `writeCounterParams` drops anything sitting at its default, so the URL a
   * reader shares off a phone is the same short URL the desk produces.
   *
   * push, not replace: a range change is a real navigation an owner expects
   * the back button to undo.
   */
  const push = useCallback(
    (next: Parameters<typeof writeCounterParams>[1], href = pathname) => {
      const qs = writeCounterParams(params, next).toString()
      // Wrapped in `startTransition` so a range or store change does not blank
      // `.mscroll` back to `loading.tsx` while it resolves — see Task 4 of the
      // streaming-architecture plan. The OLD content stays on screen with
      // `pending` true, which every page's `<Section>` turns into a stale
      // banner over the last good figures.
      startTransition(() => {
        router.push(qs ? `${href}?${qs}` : href, { scroll: false })
      })
    },
    [params, pathname, router, startTransition],
  )

  /*
   * ---------------------------------------------------------------------
   * THE PHONE'S ANSWER TO `[data-askabout]`
   * ---------------------------------------------------------------------
   *
   * `AppShell` mounts one `AskSurface`, which listens on `document` for a
   * click inside any `[data-askabout]` element and answers in the palette.
   * `Section` emits that attribute on its "Ask about this" button on EVERY
   * surface — so on the phone, where no palette is mounted, every one of
   * those buttons was drawn and did nothing. Note 55 is the same defect one
   * layer up ("this button was rendered on fifty pages and wired to
   * nothing"); rebuilding the page and leaving the button dead would have
   * been shipping it a second time.
   *
   * A palette is the wrong answer at 316px — it is a sheet over the page you
   * asked from, on a column that has no room to be behind anything — so the
   * phone ASKS BY NAVIGATING: `askHref` builds the same address the desk's
   * "Open in Ask" builds, with the store, the window and the page the
   * question was asked from, and `/m/ask` answers it. The question is in the
   * URL, so the back button is what "close the answer" means here, and the
   * answer is a link the reader can send.
   *
   * The listener sits in the SHELL and not in each page for the same reason
   * `AskSurface` sits in `AppShell`: one delegation for every route under it,
   * mounted once, surviving a tab change.
   */
  useEffect(() => {
    function onClick(e: MouseEvent) {
      const target = e.target as HTMLElement | null
      const askEl = target?.closest("[data-askabout]")
      if (!askEl) return
      // `data-askabout=""` is the bare opener — Ask with nothing asked yet,
      // which is a real state `/m/ask` draws rather than a dead click.
      const question = askEl.getAttribute("data-askabout") ?? ""
      if (!confirmLeave()) return
      startTransition(() => {
        router.push(
          askHref({ question, params, origin: askAddress(pathname, params), route: ASK_PHONE_ROUTE }),
          { scroll: false },
        )
      })
    }
    document.addEventListener("click", onClick)
    return () => document.removeEventListener("click", onClick)
  }, [params, pathname, router, startTransition])

  const [page, setPage] = useState<PageChrome>({})
  const transition = useMemo<CounterTransition>(
    () => ({ pending, startTransition }),
    [pending, startTransition],
  )

  const onSelectStore = useCallback(
    (id: string | null) => {
      const href = storeScopeHref(pathname)
      // A record's page goes to its list, a store's page to the other store's
      // ("All stores" stays on it).
      const leaves = href !== pathname || (page.storeId !== undefined && id !== null && id !== page.storeId)
      if (leaves && !confirmLeave()) return
      push({ storeId: id }, href)
    },
    [push, pathname, page.storeId],
  )
  const selectedStoreId = page.storeId !== undefined ? page.storeId : storeId

  const trail = phoneTrail(pathname)
  const windowed = hasWindow(pathname)

  const top: Omit<MTopProps, "stores"> = {
    selectedStoreId,
    onSelectStore,
    storePick: hasStorePick(pathname),
    /*
     * `phoneFor()` writes `(p.nodate ? '' : CD.chip())`, and `P.order` is
     * `nodate: true` (line 6569): one order does not have a range. `MTop`
     * emits the slot only when there is something in it, so the chip is
     * absent rather than present and inert — note 46's exact defect is a
     * control that is drawn and does nothing.
     */
    date: windowed ? (
      <MDateSheet
        presetId={presetId}
        comparisonId={comparisonId}
        range={range}
        onPreset={(id: PresetId) => push({ presetId: id })}
        onComparison={(id: ComparisonId) => push({ comparisonId: id })}
        onRange={(next: DateRange) => push({ range: next })}
      />
    ) : undefined,
    back: trail ? <PhoneBack href={trail.href} label={trail.label} /> : undefined,
  }

  return (
    <div className="ct-root ct-phone">
      {/* The store and the range, in the prototype's own phone chrome. Outside
          `.mscroll`, and so outside the fidelity surface — which is why it
          went missing without a gate noticing. */}
      {ownsPhoneHead(pathname) ? null : Array.isArray(stores) ? (
        <MTop stores={stores} {...top} />
      ) : (
        <Suspense fallback={<MTop stores={[]} storesPending {...top} />}>
          <MTopWhenStoresArrive stores={stores} {...top} />
        </Suspense>
      )}

      {/* `.mscroll` is the phone page's grid: 12px of padding, 11px between
          blocks, and the staggered entry `counter-components.css (repairs)` already repairs
          for `.mscroll > *`. */}
      <div className={ownsPhoneHead(pathname) && (hasStoreBar(pathname) || !hasStorePick(pathname)) ? "mscroll mscroll--nobar" : "mscroll"}>
        <CounterTransitionContext.Provider value={transition}>
          <PageChromeContext.Provider value={setPage}>
            <RevealOrder resetKey={revealKey}>{children}</RevealOrder>
          </PageChromeContext.Provider>
        </CounterTransitionContext.Provider>
      </div>
    </div>
  )
}

/** `MTop` once the layout's store list has arrived. */
function MTopWhenStoresArrive({
  stores,
  ...top
}: Omit<MTopProps, "stores"> & { stores: Promise<SwitchableStore[]> }) {
  return <MTop stores={use(stores)} {...top} />
}

/**
 * `.mback`, the phone's back button. `trailOf('order')` is `['orders']`, so
 * `phoneFor()` emits one with the parent's own name; a root tab has none.
 *
 * A `<Link>` rather than the prototype's `<button data-goto>`, the same trade
 * `MList` makes: `.mback` styles an `<a>` unchanged, and an anchor gets
 * middle-click, "open in new tab", the correct role and keyboard activation
 * for free. It points at the PHONE's list — a link is also what lands in the
 * address bar and in anything the reader shares.
 */
function PhoneBack({ href, label }: { href: string; label: string }) {
  return (
    <Link className="mback" href={href} aria-label={label}>
      <svg
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.9"
        aria-hidden="true"
      >
        <path d="M10 3.5L5.5 8l4.5 4.5" />
      </svg>
      <span className="mback__lb">{label}</span>
    </Link>
  )
}
