"use client"

import dynamic from "next/dynamic"
import { useEffect, useRef, useState, useSyncExternalStore } from "react"
import { useSearchParams } from "next/navigation"
import { ModalDialog } from "@/components/counter/modal-dialog"
import type { TodayData } from "@/lib/counter/adapters/checks"
import { CheckCard, loadTabs } from "./check-card"
import { CheckList, DayStrip } from "./check-list"
import type { Jump } from "./check-tasks"
import { Notices, type NoticeKey } from "./store-tools"
import { useChats, useCheckChanges } from "./use-chats"
import { findCheck, firstPick, pickOf, useChecksView, type Pick, type Picked, type Tab } from "./view"

const loadNotice = () => import("./notice-dialog")
const NoticeDialog = dynamic(() => loadNotice().then((m) => m.NoticeDialog), { ssr: false })

/** A desk window as narrow as a phone gets the phone's one-thing-at-a-time page. */
const NARROW = "(max-width: 760px)"
function useNarrow() {
  return useSyncExternalStore(
    (f) => {
      const q = window.matchMedia(NARROW)
      q.addEventListener("change", f)
      return () => q.removeEventListener("change", f)
    },
    () => window.matchMedia(NARROW).matches,
    () => false,
  )
}

/**
 * Store checks Today: a sentence, the week as seven days, then every store's
 * checks beside the picked one. It fits one screen; the list and the check
 * scroll inside it. On a phone the list is the page and a check opens over it.
 */
export function ChecksBoard({ data, phone = false }: { data: TodayData; phone?: boolean }) {
  const narrow = useNarrow()
  const single = phone || narrow
  const [view, go] = useChecksView()
  const chats = useChats(data)
  const only = useSearchParams().get("store")
  const [notice, setNotice] = useState<NoticeKey | null>(null)
  const [jump, setJump] = useState<Jump | null>(null)

  const home = firstPick(data)
  const now = home?.day ?? data.day
  // A pick from an old link that is not in this week falls back to the check going now.
  const asked = findCheck(data, view.check)
  const picked = asked ?? (single ? null : findCheck(data, pickFrom(data, only) ?? home))
  const day = picked?.day ?? data.days.find((d) => d.day === view.day)?.day ?? now
  const tab = view.tab ?? "tasks"
  const current = day === now || day === data.day
  const stores = only && data.stores.some((s) => s.id === only) ? data.stores.filter((s) => s.id === only || s.id === asked?.store.id) : data.stores

  useCheckChanges(() => void chats.refresh(), picked !== null && tab === "messages")
  // The other tabs' code, in a quiet moment, so the first tap on one is instant.
  useEffect(() => {
    const id = window.setTimeout(() => void Promise.all([loadTabs(), loadNotice()]).catch(() => {}), 1200)
    return () => window.clearTimeout(id)
  }, [])

  const tabFor = (p: Pick): Tab => {
    const chat = chats.chatOf(p.storeId, p.kind as Picked["kind"])
    const live = p.day === now || p.day === data.day
    if (live && chat.unread > 0) return "messages"
    return tab === "messages" && (!live || chat.messages.length === 0) ? "tasks" : tab
  }
  const pick = (p: Pick) => {
    setJump(null)
    go({ check: p, tab: single ? (tabFor(p) === "messages" ? "messages" : "tasks") : tabFor(p), day: single && p.day !== now ? p.day : null }, single && !asked)
  }
  const pickDay = (d: string) => {
    setJump(null)
    if (single) return go({ check: null, tab: null, day: d === now ? null : d })
    const kept = picked && findCheck(data, { ...pickOf(picked), day: d })
    // Nothing was due on this check that day: show one where something was.
    const same = kept && (kept.cell.live || kept.cell.tile.tone !== null) ? kept : null
    const best = firstPick(only ? { ...data, stores } : data, d)
    // A day opens on what went wrong in it, if this check was fine.
    const trouble = findCheck(data, best)?.cell.problem && !same?.cell.problem
    const to = same && !trouble ? pickOf(same) : (best ?? (kept && pickOf(kept)))
    if (to) go({ check: to, tab: tab === "messages" ? "tasks" : tab, day: null })
  }
  const setTab = (t: Tab) => {
    setJump(null)
    if (picked) go({ ...view, check: pickOf(picked), tab: t })
  }
  const back = () => {
    // Opened from the list: step back to it. Opened from a link: there is no
    // list behind it, so put it there.
    if ((window.history.state as { ckOpen?: boolean } | null)?.ckOpen) window.history.back()
    else go({ check: null, tab: null, day: view.day })
  }
  const find = (itemId: string, on: string) => {
    if (!picked) return
    setJump({ itemId, n: (jump?.n ?? 0) + 1 })
    go({ ...view, check: { ...pickOf(picked), day: on }, tab: "tasks" })
  }
  const card = (p: Picked) => (
    <CheckCard
      picked={p}
      data={data}
      chats={chats}
      tab={tab}
      jump={jump}
      sheet={single}
      onTab={setTab}
      onFind={find}
      onDays={() => setNotice("days")}
      onBack={single ? back : undefined}
    />
  )

  return (
    <div className="cks" data-single={single || undefined}>
      <div className="cks-top">
        <div>
          <p className="cks-lead" key={day}>
            {data.days.find((d) => d.day === day)?.sentence}
          </p>
          <Notices data={data} onOpen={setNotice} />
        </div>
        <DayStrip data={data} day={day} onDay={pickDay} />
      </div>
      <div className="cks-two">
        <CheckList data={data} stores={stores} day={day} current={current} picked={picked && !single ? pickOf(picked) : null} chats={chats} onPick={pick} />
        {!single && picked && <div className="cks-card">{card(picked)}</div>}
      </div>
      {single && <OpenCheck picked={picked} onBack={back} render={card} />}
      {notice && <NoticeDialog data={data} open={notice} onClose={() => setNotice(null)} />}
    </div>
  )
}

/** With one store picked in the store menu, the page opens on that store's check. */
function pickFrom(data: TodayData, only: string | null): Pick | null {
  const s = data.stores.find((x) => x.id === only)
  return s ? firstPick({ ...data, stores: [s] }) : null
}

/** How long a closed check takes to slide away; a little over `--ct-dur-rise`. */
const LEAVE_MS = 240

/** One check over the whole phone. Slides in, and away again when it closes. */
function OpenCheck({ picked, onBack, render }: { picked: Picked | null; onBack: () => void; render: (p: Picked) => React.ReactNode }) {
  const [shown, setShown] = useState(picked)
  if (picked && picked !== shown) setShown(picked)
  const leaving = !picked && shown !== null
  const box = useRef<HTMLDivElement>(null)
  const isOpen = shown !== null
  useEffect(() => {
    if (!leaving) return
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches
    const id = window.setTimeout(() => setShown(null), still ? 0 : LEAVE_MS)
    return () => window.clearTimeout(id)
  }, [leaving])
  // iOS lays the keyboard over the page: keep the check in the part still seen,
  // so the message field sits on the keyboard.
  useEffect(() => {
    const vv = window.visualViewport
    if (!isOpen || !vv) return
    const fit = () => {
      const el = box.current
      if (!el || vv.scale > 1.01) return
      el.style.setProperty("--cks-h", `${Math.round(vv.height)}px`)
      el.style.setProperty("--cks-y", `${Math.round(vv.offsetTop)}px`)
    }
    fit()
    vv.addEventListener("resize", fit)
    vv.addEventListener("scroll", fit)
    return () => {
      vv.removeEventListener("resize", fit)
      vv.removeEventListener("scroll", fit)
    }
  }, [isOpen])
  if (!shown) return null
  return (
    <ModalDialog className="cks-view" aria-label={`${shown.name} · ${shown.label}`} onClose={onBack}>
      <div className="cks-view__in" data-leaving={leaving || undefined} ref={box}>
        {render(shown)}
      </div>
    </ModalDialog>
  )
}
