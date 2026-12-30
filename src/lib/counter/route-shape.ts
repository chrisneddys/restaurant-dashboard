/**
 * What SHAPE a Counter route is, read off the route string alone.
 *
 * Note 48 again — "the route strings already knew the way." `Topbar` already
 * derives its parent crumb from `pathname` against `NAV_GROUPS`, and `Rail`
 * lights its current item the same way. These two facts are the rest of what
 * the chrome needs once it lives in a layout instead of in each page:
 *
 *   1. whether the page has a WINDOW at all, and
 *   2. where "pick a store" should go when it does not.
 *
 * Both were page props before the chrome moved (`presetId` / `onSelectPreset`
 * omitted by the order island, `goToStoreList` written out by it). Derived
 * here they are known during the FIRST render, on the server — which matters,
 * because the phone's date chip sits inside the fidelity surface and a control
 * that appears and then vanishes on hydration is worse than one that is simply
 * right. Anything a route string genuinely cannot know goes through
 * `PageChrome` instead.
 */

/**
 * A RECORD route: its subject is one thing that happened at one instant, so
 * there is no range to widen, no comparison to make and nothing for `?range=`
 * to mean. `nodate: true` in the prototype (line 6569).
 *
 * One entry per surface, because the desk and the phone are different routes
 * for the same page (`src/proxy.ts` redirects on a phone user agent).
 */
const RECORD_ROUTES: readonly { readonly match: RegExp; readonly list: string }[] = [
  { match: /^\/dashboard\/orders\/[^/]+\/?$/, list: "/dashboard/orders" },
  { match: /^\/m\/orders\/[^/]+\/?$/, list: "/m/orders" },
  { match: /^\/dashboard\/labor\/(write-ups|people)\/[^/]+\/?$/, list: "/dashboard/labor" },
  { match: /^\/m\/labor\/(write-ups|people)\/[^/]+\/?$/, list: "/m/labor" },
  { match: /^\/dashboard\/checks\/task\/?$/, list: "/dashboard/checks/history" },
  { match: /^\/m\/checks\/task\/?$/, list: "/m/checks/history" },
  { match: /^\/dashboard\/stores\/[^/]+\/day\/?$/, list: "/dashboard/stores" },
  { match: /^\/m\/stores\/[^/]+\/day\/?$/, list: "/m/stores" },
]

function recordRoute(pathname: string) {
  return RECORD_ROUTES.find((r) => r.match.test(pathname)) ?? null
}

/**
 * The prototype's `nodate`, which is WIDER than "this is a record".
 *
 * `P.<page>.nodate` turns off `CD.chip()` in `phoneFor()` and `CD.bar()` on
 * the desk, and eleven pages carry it. Two of them are records (an order, an
 * invoice) and the rest are not: Stores, the store file, New store, Start a
 * count, a count session, More, Settings, and the two doors — pages whose
 * subject is a LIST OF THINGS THAT ARE, not a period of trading. There is no
 * window over "which stores exist" to widen or compare, so the control was
 * drawn on every one of them and changed nothing, which is note 46 exactly
 * ("a control that is drawn and does nothing").
 *
 * Phone paths, plus Ask on both surfaces. The desk draws the same control
 * from the same flag and has the same surplus on the same pages; correcting
 * it there is a change to routes this pass has not looked at, so it is left
 * named here rather than made silently — Ask is the exception because its
 * control was removed on purpose (see the entry).
 */
const NO_WINDOW_ROUTES: readonly RegExp[] = [
  /*
   * ASK, BOTH SURFACES — the one desk entry, and a decision rather than the
   * prototype's flag. The range only ever reached the model as a sentence
   * ("reading Sep 1 – Sep 7 unless you say otherwise"), and the question's
   * own words override it, so a date control on Ask was a picker that set a
   * default the next sentence could undo. The 2026-09-07 rebuild took the
   * control off the desk head; this takes the phone chip and the palette's
   * "Change the range" group off with it, so no surface offers what the
   * page no longer does. `?range=` still reads — it is the stated default.
   */
  /^\/dashboard\/ask\/?$/,
  /^\/m\/ask\/?$/,
  /*
   * INVENTORY, BOTH SURFACES. Its pages pick their own time: Summary has its
   * week tabs, Waste is the last 7 days, Missing runs between two
   * inventories, Order and Items are the shelf as it stands. None reads
   * `?range=`, so the bar's date chip sat beside Summary's week tabs and
   * changed nothing. Every route under the section, the inventory walk and
   * the sizes page included.
   */
  /^\/dashboard\/count(\/.*)?$/,
  /^\/m\/count(\/.*)?$/,
  /*
   * STORE CHECKS TODAY ON A PHONE. The page has its own seven days to tap, and
   * read no range, so the bar's date chip beside them changed nothing.
   */
  /^\/m\/checks(\/(history|report|checklists|crew|posters))?\/?$/,
  /*
   * Menu items reads the last 30 days unless told otherwise, so its page draws
   * its own picker; the top bar's read "yesterday" beside it.
   * Its New screen always looks back 30 days and reads no range.
   */
  /^\/m\/menu\/items(\/new)?\/?$/,
  /^\/m\/more\/?$/,
  /^\/m\/settings\/?$/,
  /*
   * `/m/stores` and `/m/stores/new`, but NOT `/m/stores/<id>`.
   *
   * The prototype draws no chip on the store file either, and that is an
   * ARTEFACT rather than a decision: `.mtop` reads `p.nodate` where `p` is the
   * HOST page, the store file is a view of Stores, and Stores is `nodate`.
   * `P.storecosts` itself sets none, which is why the DESK draws the bar on
   * it — and the page needs it. Every fixed cost on that screen is prorated to
   * the selected range and its strip's second cell is literally "this range",
   * so removing the only control that changes it makes the figure a claim
   * about a window the reader cannot see or move. Note 42, in reverse.
   */
  /^\/m\/stores(\/new)?\/?$/,
  /^\/m\/invoices\/[^/]+\/?$/,
  // Write-ups look back 90 days, reviews and add-ons 30, whatever `?range=` says.
  /^\/m\/labor\/write-ups\/?$/,
  /^\/m\/analytics\/reviews\/?$/,
  /^\/m\/menu\/add-ons\/?$/,
  // The list of past inventories is every one ever done: it reads no range either.
  /^\/m\/operations\/inventory\/counts(\/[^/]+)?\/?$/,
  /^\/dashboard\/operations\/inventory\/counts(\/[^/]+)?\/?$/,
  /*
   * `/m/operations/inventory/count/new` is NOT here, and `P.countnew` does
   * carry `nodate: true`. The prototype rewrites every link to a view child
   * into its host plus a tab, so Start a count renders as `phoneFor('inventory')`
   * and it is INVENTORY'S flag the chip reads — checked against the rendered
   * frame, which draws "Aug 15 – 21, 2026" on it. Counts is the same case, and
   * for the same reason is also absent. A tab does not change the window.
   */
  // Alerts is every open alert, Decisions picks its own week, and prices are
  // read against the last 120 days: none of them reads `?range=` (#492).
  /^\/m\/(alerts|decisions|ingredients\/prices)\/?$/,
  // Shop, TV screens, Monitoring, Developer and People each keep their own time, or have none (#492).
  /^\/m\/(shop|screens|monitoring|developer|admin\/people)(\/.*)?$/,
  /^\/m\/forbidden\/?$/,
  /^\/m\/not-found\/?$/,
]

/**
 * Does this route have a date window? False on a record route and on the
 * pages above, and the two things that turn off with it are the ⌘K palette's
 * "Change the range" group and the phone's `.mtop` date chip.
 */
export function hasWindow(pathname: string): boolean {
  if (recordRoute(pathname) !== null) return false
  return !NO_WINDOW_ROUTES.some((r) => r.test(pathname))
}

/**
 * Inventory's home and each store's screen (layout C, 2026-12-17) pick the
 * store themselves: the home is a card per store, a store's screen has its
 * own chips and the store's name always in view. On those the phone shell
 * leaves its top bar off: its store button would be a second control for the
 * same choice, and those pages have no date range and their own back arrow in
 * the head. So does the one-item page (2026-12-09), which
 * is drawn as the item sheet is. Items & sizes is not scoped by a store at
 * all and has its own back arrow, so it drops the top bar too (#377). The
 * inventory walk keeps the shell's bar.
 */
const STORE_BAR_ROUTES = /^\/m\/count(\/(setup|order|history|item\/[^/]+))?\/?$/

export function hasStoreBar(pathname: string): boolean {
  return STORE_BAR_ROUTES.test(pathname)
}

/**
 * Phone pages that are about every store at once and read no `?store=`: the
 * website's shop, the TV screens, Monitoring, Developer, People, and the two
 * price pages (one price list for the whole business). A store button there
 * changed the button and nothing else (#492).
 */
const NO_STORE_ROUTES = /^\/m\/((shop|screens|monitoring|developer|admin\/people)(\/.*)?|(ingredients|invoices)\/prices\/?)$/

/** Does the phone's top bar offer a store here? */
export function hasStorePick(pathname: string): boolean {
  return !NO_STORE_ROUTES.test(pathname)
}

/**
 * Ask on the phone draws its own head (`AskHead`: the CNE AI mark, search
 * past answers, new question — the approved "A · Thread" mock-ups, owner
 * 2026-12-20), so the shell's top bar would be a second head above it. The
 * question carries its scope in the URL, as it always has.
 */
const OWN_HEAD_ROUTES = /^\/m\/ask\/?$/

/**
 * Does the shell leave `.mtop` off this phone route? True wherever the store
 * bar replaces it, on Ask, and where the bar would hold nothing: no store to
 * pick, no dates and no way back.
 */
export function ownsPhoneHead(pathname: string): boolean {
  if (hasStoreBar(pathname) || OWN_HEAD_ROUTES.test(pathname)) return true
  return !hasStorePick(pathname) && !hasWindow(pathname) && phoneTrail(pathname) === null
}

/**
 * Where picking a store goes. On a page scoped by `?store=` that is the page
 * itself; on a record route, selecting a store cannot re-scope a page about
 * one order, so it goes to that store's LIST instead — which is the decision
 * both order islands used to write out by hand.
 */
export function storeScopeHref(pathname: string): string {
  return recordRoute(pathname)?.list ?? pathname
}

/**
 * The DESK route a phone route is the phone of — `/m/analytics` →
 * `/dashboard/analytics`, `/m` → `/dashboard`.
 *
 * `NAV_GROUPS` is written in desk hrefs (it is the desk's rail), so anything
 * that resolves a route to a nav destination — `Topbar`'s crumb,
 * `describeAskContext`'s subject — resolves nothing at all when handed a `/m`
 * pathname. That is how the phone's Ask would have prepended "Answering about
 * Dashboard" to a question asked from Analytics.
 *
 * A RULE, not a table, and deliberately: `src/proxy.ts` maps a desk path
 * to a phone path by keeping the segment name (`/dashboard/x` → `/m/x`) for
 * every route where both exist, so the inverse is the same rule read
 * backwards. The three that do NOT follow it — `/dashboard/settings` → `/m/more`,
 * `/dashboard/menu-profit` → `/m/product-mix`, `/dashboard/admin/monitoring`
 * → `/m/monitoring` — come back as `/dashboard/more`, `/dashboard/product-mix`
 * and `/dashboard/monitoring`, none of which is a nav destination, so they
 * resolve to NOTHING rather than to the wrong page. That is the same trade
 * `describeAskContext` already makes with its untrusted `?asked=`: a value it
 * cannot match is dropped, never guessed at.
 */
export function deskRouteFor(pathname: string): string {
  if (pathname === "/m") return "/dashboard"
  if (pathname.startsWith("/m/")) return `/dashboard/${pathname.slice("/m/".length)}`
  return pathname
}

/**
 * `trailOf()` for the phone's `.mback`. A root tab has no trail and gets no
 * back button — a back button to nowhere is the same defect as a chevron to
 * nowhere.
 *
 * This carried ONE route (`/m/orders/<id>`), so eleven phone screens that the
 * design gives a back button had none. Read off the prototype rather than
 * guessed: `trailOf()` is run for all 53 pages and the rendered `.mback` label
 * recorded, which is the list below.
 *
 * ## Why a table and not the prototype's own derivation
 *
 * `PARENT` (prototype line 8145) derives the trail by walking a route string
 * up a segment at a time until it finds another page. Ported literally that
 * rule is WRONG here, and one pair shows why:
 *
 *     /m/ingredients/<id>     back -> Ingredients
 *     /m/ingredients/prices   back -> nothing
 *
 * Both sit one segment under `/m/ingredients` and they differ because Prices
 * is a VIEW of Ingredients — the prototype rewrites a link to a view child
 * into its host plus a tab, so `prices` is never a page you arrived at, it is
 * a tab you pressed, and a tab does not get a back button. Ours are real
 * routes (see `nav.ts`: "a route you cannot bookmark is not a route"), so the
 * distinction the prototype gets from `VIEWOF` has to be stated. The same is
 * true of Counts under Inventory, Packaging under Vendors, and Mix under Menu.
 *
 * The label is the parent's name as the prototype draws it, which is not
 * always the parent's page title: `/m/operations/inventory/counts/<id>` goes
 * back to "Stock counts", the name that page carries in `NAVNAME`.
 */
const PHONE_TRAILS: readonly {
  readonly match: RegExp
  readonly href: string
  readonly label: string
}[] = [
  // Record routes: one thing that happened, and the list it came from.
  { match: /^\/m\/orders\/[^/]+\/?$/, href: "/m/orders", label: "Orders" },
  { match: /^\/m\/invoices\/[^/]+\/?$/, href: "/m/invoices", label: "Invoices" },
  { match: /^\/m\/recipes\/[^/]+\/?$/, href: "/m/recipes", label: "Recipes" },
  { match: /^\/m\/ingredients\/(?!prices\/?$)[^/]+\/?$/, href: "/m/ingredients", label: "Ingredients" },
  { match: /^\/m\/labor\/write-ups\/[^/]+\/?$/, href: "/m/labor/write-ups", label: "Write-ups" },
  { match: /^\/m\/labor\/(write-ups|people\/[^/]+)\/?$/, href: "/m/labor", label: "Labor" },
  { match: /^\/m\/checks\/task\/?$/, href: "/m/checks/history", label: "Check history" },
  { match: /^\/m\/analytics\/reviews\/?$/, href: "/m/analytics", label: "Analytics" },
  { match: /^\/m\/menu\/add-ons\/?$/, href: "/m/menu", label: "Menu" },
  { match: /^\/m\/stores\/[^/]+\/day\/?$/, href: "/m/stores", label: "Stores" },
  { match: /^\/m\/menu\/catalog\/[^/]+\/?$/, href: "/m/menu/catalog", label: "Menu catalog" },
  {
    match: /^\/m\/operations\/inventory\/counts\/[^/]+\/?$/,
    href: "/m/count/history",
    label: "History",
  },
  {
    match: /^\/m\/operations\/vendors\/[^/]+\/?$/,
    href: "/m/operations/vendors",
    label: "Vendors",
  },
  // Past inventories (`/m/operations/inventory/counts`) is not here: it hangs
  // off Inventory's home and draws its own ‹ arrow back there, like Sizes &
  // list, so a top-bar "‹ Operations" was a second way back to the wrong
  // place (#395).
  // The three Operations children. Inventory and Vendors are pages under it;
  // their own view tabs (Counts, Start a count, Packaging) inherit the same
  // parent, because a tab does not change which page you are on.
  {
    match: /^\/m\/operations\/(inventory|vendors|packaging)(\/count\/new)?\/?$/,
    href: "/m/operations",
    label: "Operations",
  },
]

export function phoneTrail(pathname: string): { href: string; label: string } | null {
  const hit = PHONE_TRAILS.find((t) => t.match.test(pathname))
  return hit ? { href: hit.href, label: hit.label } : null
}
