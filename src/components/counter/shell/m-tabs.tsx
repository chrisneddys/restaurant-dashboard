"use client"

import { IntentLink } from "./intent-link"
import { usePathname, useSearchParams } from "next/navigation"
import { activePhoneTab, PHONE_TABS, type PhoneTab } from "@/lib/counter/phone-tabs"
import { scopeQuery } from "@/lib/counter/url-state"

/**
 * `.mtabs` — the phone's bottom bar, which this product did not have.
 *
 * The prototype builds it in `phoneFor()` (line 8738) as the last child of
 * `.pframe`, and `counter-components.css` already carried every rule for it
 * (`.mtabs`, `.mtab`, `.mtab--ask .bub`) from the day the sheet was extracted.
 * Nothing rendered them. What the phone drew instead was the pre-Counter
 * `MobileTabBar` — five lucide glyphs in a `--paper` bar, labelled
 * Home / Count / Invoices / Orders / More — so the surface a reader touches on
 * every single screen was the one piece of the old design that had never been
 * replaced, and the raised Ask disc that is the phone's answer to ⌘K did not
 * exist at all.
 *
 * The phone crossover spec under `e2e/mobile/` says so in its own docblock:
 * "The old design cannot be unloaded from these routes until that tab bar is
 * rebuilt in Counter, and that is a design job rather than a bug fix." This is
 * that job. (Its filename is not spelled out here on purpose — this file opens
 * a Counter token root, and `tests/styles/token-parity.test.ts` sweeps every
 * such file for the old design's name.)
 *
 * ## Words, not glyphs (owner, 2026-12-09)
 *
 * The approved mock-ups draw the bar as five mono words with a short red bar
 * over the current one, and no icons: the prototype's icon row and its raised
 * red Ask disc are gone. Ask is an ordinary tab. Each tab is the full height
 * of the bar, so the tap target stays at least 44px tall.
 *
 * `<Link>` rather than the prototype's `<button data-goto>`, the same trade
 * `MList` and `PhoneBack` make: an anchor gets middle-click, "open in new
 * tab", the correct role and keyboard activation for free, and `.mtab` styles
 * one unchanged.
 *
 * ## The window travels
 *
 * Tab links carry the current query string. Every Counter figure is a claim
 * about a window, and a bar that dropped `?range=` would silently reset the
 * range each time a reader moved between Today and Invoices — the same defect
 * as note 42 ("a range that only changes the label is a lie"), one level up.
 * `PhoneShell`'s controls write those parameters; this bar preserves them.
 */
export function MTabs() {
  const pathname = usePathname() ?? "/m"
  const searchParams = useSearchParams()
  // On a desk page (see `AppShell`'s `.ct-deskbar`) the tab is the one its
  // phone twin would light: `/dashboard/count/setup` is Count, not Today.
  const active = activePhoneTab(pathname.replace(/^\/dashboard(?=\/|$)/, "/m"))
  // Only the window and the store travel (as on the rail): a page's own
  // picks — a search, a filter, the open check — stay on that page. Carrying
  // `?q=` onto Ask made Ask send it as a question.
  const qs = scopeQuery(new URLSearchParams(searchParams?.toString() ?? ""))

  /*
   * THE TOKEN ROOT TRAVELS WITH THE BAR, and that is not decoration.
   *
   * `.mtabs` reads `--chrome`, `--line` and `--accent`, which the alias layer
   * declares only on a Counter root. This bar is mounted by
   * `src/app/(mobile)/m/layout.tsx`, which is still the pre-Counter shell and
   * loads its stylesheets. Opening the root THERE would have put the old
   * design and a Counter root in one file, which
   * `tests/styles/token-parity.test.ts` fails on by design: every file that
   * can open one must be free of the old design, so that nothing of it is
   * ever rendered inside a root reading an unprefixed token the alias layer
   * has re-answered with a Counter value.
   *
   * Owning the root here keeps that true. The wrapper is a SIBLING of the old
   * shell's roots and never an ancestor — custom properties inherit downward
   * only — and its whole subtree is this file's ported markup. It holds
   * nothing but a fixed element, so it takes no space in the flow.
   */
  return (
    <div className="ct-root ct-phone">
      <nav className="mtabs" aria-label="Primary">
        {PHONE_TABS.map((tab) => (
          <MTab key={tab.id} tab={tab} on={tab.id === active} qs={qs} />
        ))}
      </nav>
    </div>
  )
}

function MTab({ tab, on, qs }: { tab: PhoneTab; on: boolean; qs: string }) {
  const href = qs ? `${tab.href}?${qs}` : tab.href
  // `aria-current` is the only active marker: the red bar over the label and
  // the ink label in `counter-components.css` key on it, so what a reader sees
  // and what a screen reader hears come from the same attribute. Ask is an
  // ordinary tab, marked the same way when it is the page.
  return (
    <IntentLink className="mtab" href={href} aria-current={on ? "page" : undefined}>
      <span>{tab.label}</span>
    </IntentLink>
  )
}
