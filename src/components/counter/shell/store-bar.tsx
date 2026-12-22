"use client"

import { Suspense, createContext, use, type MouseEvent, type ReactNode } from "react"
import { IntentLink as Link } from "@/components/counter/shell/intent-link"
import { usePathname, useSearchParams } from "next/navigation"
import { shortStoreName } from "@/lib/checks/names"
import type { SwitchableStore } from "./store-switcher"

/**
 * The store bar: All and each store, short names, side by side (Inventory,
 * owner-approved 2026-12-07). On a phone it sits just above the bottom tab
 * bar, in reach of a thumb; on the desk it sits in the page head.
 *
 * ONE STORE STATE. It writes `?store=`, the same parameter the shell's own
 * store picker writes and every Counter page reads (`url-state.ts`), as plain
 * links: so reload, back and a shared link keep the store, and a store picked
 * in the rail on the desk is the one lit here. On the phone the shell leaves
 * its top bar off the screens that carry this bar (`route-shape.ts`,
 * `hasStoreBar`), so there is one store control on screen, not two.
 *
 * The store list comes from the section's layout as a promise
 * (`StoreBarStores`), the shell's own `getOverviewStores()`: the bar draws
 * with the page's first paint and fills in its names when the list lands,
 * whatever the page's own figures are still doing.
 */
const StoresContext = createContext<Promise<SwitchableStore[]> | null>(null)

export function StoreBarStores({ stores, children }: { stores: Promise<SwitchableStore[]>; children: ReactNode }) {
  return <StoresContext.Provider value={stores}>{children}</StoresContext.Provider>
}

/**
 * The section's store names, short and by name, for a loading outline that
 * shows them before any figure. Null until the list lands.
 */
export function StoreNames({ children }: { children: (names: string[] | null) => ReactNode }) {
  const stores = use(StoresContext)
  if (!stores) return <>{children(null)}</>
  return (
    <Suspense fallback={children(null)}>
      <NamesArrived stores={stores}>{children}</NamesArrived>
    </Suspense>
  )
}

function NamesArrived({ stores, children }: { stores: Promise<SwitchableStore[]>; children: (names: string[] | null) => ReactNode }) {
  return <>{children(use(stores).map((s) => shortStoreName(s.name)).sort((a, b) => a.localeCompare(b)))}</>
}

/**
 * One store's short name by its id, from the same list, for an outline that
 * names the store before its figures (Inventory's store screen: the name is
 * always on screen). Null until the list lands or when the id is not on it.
 */
export function StoreNamed({ id, children }: { id: string; children: (name: string | null) => ReactNode }) {
  const stores = use(StoresContext)
  if (!stores) return <>{children(null)}</>
  return (
    <Suspense fallback={children(null)}>
      <NameArrived stores={stores} id={id}>{children}</NameArrived>
    </Suspense>
  )
}

function NameArrived({ stores, id, children }: { stores: Promise<SwitchableStore[]>; id: string; children: (name: string | null) => ReactNode }) {
  const s = use(stores).find((x) => x.id === id)
  return <>{children(s ? shortStoreName(s.name) : null)}</>
}

/**
 * A figure that is not a number yet: what is shown, and what a screen reader
 * hears in its place ("can't tell yet"). `mark: "cant"` draws the same "can't
 * tell" mark the home list's tag carries (three empty bars in a dashed box)
 * instead of text.
 */
export type StoreBarFigure = { show?: string; mark?: "cant"; say: string }

export type StoreBarProps = {
  /** A figure under a store's name on this page ("5"), by store id; `all` under All. */
  figures?: Record<string, string | number | StoreBarFigure | null | undefined>
  /** Query keys that belong to the screen as it stands and do not follow a store change (an open sheet). */
  drop?: string[]
}

export function StoreBar(props: StoreBarProps) {
  const stores = use(StoresContext)
  if (!stores) return null
  return (
    <Suspense fallback={<Bar stores={null} {...props} />}>
      <Arrived stores={stores} {...props} />
    </Suspense>
  )
}

function Arrived({ stores, ...props }: StoreBarProps & { stores: Promise<SwitchableStore[]> }) {
  return <Bar stores={use(stores)} {...props} />
}

function Bar({ stores, figures, drop = [] }: StoreBarProps & { stores: SwitchableStore[] | null }) {
  const pathname = usePathname() ?? ""
  const params = useSearchParams()
  // One store has nothing to pick between.
  if (stores && stores.length < 2) return null
  const asked = params.get("store")
  const current = stores?.some((s) => s.id === asked) ? asked : null
  const to = (id: string | null) => {
    const q = new URLSearchParams(params.toString())
    for (const k of drop) q.delete(k)
    if (id) q.set("store", id)
    else q.delete("store")
    const s = q.toString()
    return s ? `${pathname}?${s}` : pathname
  }
  // The page already holds every store's figures, so a pick only has to change
  // the address: `pushState` moves `?store=` (Next keeps `useSearchParams` in
  // step with it) without asking the server for the same page again. The href
  // is still a real link: a new tab, a long press and a reload all get it.
  const go = (e: MouseEvent<HTMLAnchorElement>, href: string) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
    e.preventDefault()
    window.history.pushState(null, "", href)
  }
  const cell = (id: string | null, name: string) => (
    <Link key={id ?? "all"} href={to(id)} aria-current={current === id ? "true" : undefined} scroll={false} prefetch={false} onClick={(e) => go(e, to(id))}>
      {name}
      {figures ? <Figure value={figures[id ?? "all"]} /> : null}
    </Link>
  )
  return (
    <nav className="ih-sbar" aria-label="Store">
      {cell(null, "All")}
      {/* Until the list lands, All keeps the width it will have beside three stores, so it does not jump. */}
      {stores === null ? [0, 1, 2].map((i) => <span key={i} aria-hidden="true" />) : null}
      {/* By name, the order every screen under the bar lists its stores in. */}
      {(stores ?? [])
        .map((s) => ({ id: s.id, name: shortStoreName(s.name) }))
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((s) => cell(s.id, s.name))}
    </nav>
  )
}

function Figure({ value }: { value: string | number | StoreBarFigure | null | undefined }) {
  if (value !== null && typeof value === "object") {
    return (
      <>
        <span className="ih-sbar__n" aria-hidden="true">
          {value.mark === "cant" ? (
            <span className="cu-sure cu-sure--cant cu-sure--mark">
              <i><b style={{ height: 4 }} /><b style={{ height: 6 }} /><b style={{ height: 8 }} /></i>
            </span>
          ) : value.show}
        </span>
        <span className="sr-only">, {value.say}</span>
      </>
    )
  }
  return <span className="ih-sbar__n">{value ?? ""}</span>
}
