"use client"

import "@/styles/counter-checks-history.css"

import { useEffect, useState } from "react"
import dynamic from "next/dynamic"
import { LoadingBlock, Section, useCounterTransition, usePageChrome } from "@/components/counter"
import { useUrlParam } from "@/components/counter/keep/use-url-param"
import { useOnPhone } from "@/components/counter/shell/use-surface"
import { Answer, Tabs } from "@/components/counter/ui"
import type { HistoryPageData, HistoryPageSections } from "@/lib/counter/adapters/checks-history"
import { setNoteFixed } from "@/lib/counter/actions/checks-history"
import type { SectionSources } from "@/lib/counter/adapters/types"
import {
  cellsOf, findCell, fixRows, hasDetail, isMonth, isProblem, kindName, monthOf, monthSentence, pickKey, pickOf, pickOnDay, problemsOf, resolvePick, searchMonth,
  type CheckDetail, type FixRow, type HistoryCell, type HistoryMonth, type HistoryNote, type Pick, type SearchMonth,
} from "@/lib/checks/history-view"
import { minutesLabel } from "@/lib/checks/time"
import { ChecksHead } from "../checks-head"
import { Icon, SearchBox, Split, useSay } from "../kit"
import { Calendar, MonthHead } from "./calendar"
import { checkExtra, checkKey, monthKey, notesKey, photosKey, reachCheck, searchKey } from "./keys"
import { DayChecks, Found, Problems, Reach, TryAgain } from "./lists"
import type { BigPhoto } from "./photo-viewer"
import { ensure, patchKept, seed, useRemote } from "./remote"
import { HistorySkeleton, PanelSkeleton } from "./skeleton"
import { useAsk, type Ask } from "./use-ask"
import { useReview } from "./use-review"

const loadPanel = () => import("./panel")
// A phone opens on the month, so the check behind a day is its own file.
const CheckPanel = dynamic(() => loadPanel().then((m) => m.CheckPanel), { loading: () => <PanelSkeleton /> })
const PhotoWall = dynamic(() => import("./photo-wall").then((m) => m.PhotoWall), { loading: () => <LoadingBlock /> })
const PhotoViewer = dynamic(() => import("./photo-viewer").then((m) => m.PhotoViewer), { loading: () => <LoadingBlock /> })

/**
 * Store checks, History (owner-approved wireframe 2026-12-24): a month at a
 * glance, every problem in a list, the photos side by side and a search, with
 * the picked check open beside them (full screen on a phone). The desk and
 * the phone draw this same client.
 */
export function ChecksHistoryClient({ sections }: { sections: SectionSources<HistoryPageSections> }) {
  usePageChrome({ leaf: "History", askSuggestions: ["Which check gets missed most?"] })
  const { pending } = useCounterTransition()
  return (
    <>
      <ChecksHead sub="Every check, any day" />
      <Section bare keep title="History" data={sections.history} pending={pending} placeholder={<HistorySkeleton />}>
        {(d) => <History data={d} />}
      </Section>
    </>
  )
}

const VIEWS = [
  { key: "cal", label: "Calendar" },
  { key: "prob", label: "Problems" },
  { key: "pho", label: "Photos" },
]
/** How old the month on screen may get before coming back to the tab reads it again. */
const FRESH_MS = 60_000

function History({ data }: { data: HistoryPageData }) {
  const phone = useOnPhone()
  const [ask, setAsk] = useAsk()
  const [query, setQuery] = useUrlParam("q", "", 300)
  const [finding, setFinding] = useState(query !== "")
  // A link that names a check opens it on a phone too.
  const [open, setOpen] = useState(ask.kind !== null)
  const [mark, setMark] = useState<string | null>(null)
  const [big, setBig] = useState<BigPhoto | null>(null)
  const { say, fail, bar } = useSay()

  const stores = data.month.stores
  const account = stores[0].id
  const store = stores.some((s) => s.id === ask.store) ? ask.store : null
  const last = monthOf(data.month.today)
  const asked = ask.day && isMonth(monthOf(ask.day)) ? monthOf(ask.day) : isMonth(ask.month) ? ask.month : last
  const month = asked > last ? last : asked

  // What the page brought is kept first, so nothing below asks for it again.
  useEffect(() => {
    seed(monthKey(account, data.month.month), data.month, data.month.asOf)
    seed(notesKey(account), data.notes, data.month.asOf)
    if (data.first) seed(checkKey(account, data.first), data.first, data.first.asOf)
  }, [account, data])

  const read = useRemote<HistoryMonth>(monthKey(account, month), data.month.month === month ? data.month : undefined, { maxAge: FRESH_MS })
  const m = read.data ?? null
  const notes = useRemote<HistoryNote[]>(notesKey(account), data.notes, { still: true }).data ?? data.notes

  const cells = m ? cellsOf(m, store) : []
  const pick = m ? resolvePick(m, { ...ask, store }) : null
  const cell = m ? findCell(m, pick) : null
  const wants = cell !== null && pick !== null && hasDetail(cell)
  const brought = data.first && pick && pickKey(data.first) === pickKey(pick) ? data.first : undefined
  const detail = useRemote<CheckDetail>(wants ? checkKey(account, pick) : null, brought, { extra: checkExtra(cell) })
  const words = useRemote<SearchMonth>(query.trim().length > 0 ? searchKey(account, month) : null)
  const review = useReview(account, say, fail)

  // The problems either side of the open one are fetched ahead, so the arrows never wait.
  const problems = problemsOf(cells)
  const place = pick ? problems.findIndex((c) => m && pickKey(pickOf(m, c)) === pickKey(pick)) : -1
  const near = (dir: 1 | -1): HistoryCell | null => {
    if (problems.length === 0) return null
    if (place >= 0) return problems.length > 1 ? problems[(place + dir + problems.length) % problems.length] : null
    const day = pick?.day ?? last
    return (dir === 1 ? problems.find((c) => c.day <= day) : problems.findLast((c) => c.day > day)) ?? problems[dir === 1 ? 0 : problems.length - 1]
  }
  const ready = detail.data !== undefined
  const older = near(1)
  const newer = near(-1)
  useEffect(() => {
    if (!m || !ready) return
    for (const c of [older, newer]) if (c) reachCheck(m, c)
  }, [m, ready, older, newer])

  useEffect(() => void loadPanel(), [])
  // The big viewer is fetched once photos are on show, so a pressed one opens at once.
  const looking = ask.view === "pho" || ask.tab === "photos"
  useEffect(() => {
    if (looking) void import("./photo-viewer")
  }, [looking])

  // Coming back to the tab: a check may have closed since.
  useEffect(() => {
    const key = monthKey(account, month)
    const back = () => {
      if (!document.hidden) void ensure(key, FRESH_MS)
    }
    document.addEventListener("visibilitychange", back)
    return () => document.removeEventListener("visibilitychange", back)
  }, [account, month])

  const reach = (c: HistoryCell | null) => {
    if (m && c && hasDetail(c)) reachCheck(m, c)
  }
  const reachPick = (p: Pick | null) => m && reach(findCell(m, p))
  const show = (p: Pick, more: Partial<Ask> = {}) => {
    setMark(null)
    setAsk({ day: p.day, kind: p.kind, at: store ? null : p.storeId, month: null, ...more })
    setOpen(true)
  }
  const onDay = (day: string) => {
    if (!m) return
    setMark(null)
    const p = pickOnDay(m, store, day, pick)
    // On a phone a day opens its list; the desk opens its check beside the month.
    setAsk(phone || !p ? { day, kind: null, at: null, month: null } : { day, kind: p.kind, at: store ? null : p.storeId, month: null })
  }
  const onMonth = (to: string) => {
    setMark(null)
    setAsk({ month: to === last ? null : to, day: null, kind: null, at: null })
  }
  const onStore = (key: string) => {
    const to = key === "all" ? null : key
    setMark(null)
    setAsk(to || !ask.day || !pick ? { store: to, at: null } : { store: null, at: pick.storeId })
  }
  const onView = (view: string) => {
    setQuery("")
    // Problems opens on a problem.
    setAsk(view === "prob" && cell && !isProblem(cell) ? { view, day: null, kind: null, at: null, month: month === last ? null : month } : { view })
  }
  const onFix = async (row: FixRow) => {
    const ids = new Set(row.ids)
    const gone = notes.filter((n) => ids.has(n.id))
    const take = () => patchKept<HistoryNote[]>("notes?", (l) => (l.some((n) => ids.has(n.id)) ? l.filter((n) => !ids.has(n.id)) : l))
    const putBack = () => patchKept<HistoryNote[]>("notes?", (l) => [...l.filter((n) => !ids.has(n.id)), ...gone].sort((a, b) => (a.day < b.day ? 1 : a.day > b.day ? -1 : 0)))
    const save = async (fixed: boolean) => {
      const r = await setNoteFixed({ markIds: row.ids, fixed }).catch(() => ({ ok: false as const, error: "That did not save. Try again." }))
      if (r.ok) return
      if (fixed) putBack()
      else take()
      fail(r.error)
    }
    take()
    const saving = save(true)
    say("Marked fixed.", () => {
      putBack()
      // After the first save is in, so the two cannot land the wrong way round.
      void saving.then(() => save(false))
    })
    await saving
  }

  const sentence = m ? monthSentence(m, store) : null
  const hits = words.data && m ? searchMonth(words.data, store, query, minutesLabel) : null
  const searching = query !== ""
  const wall = ask.view === "pho" && !searching
  const title = m && cell ? `${m.stores[cell.s].name} · ${kindName(cell.kind)}` : "Store check"
  const search = (
    <div className="ckh-find" onFocus={() => void ensure(searchKey(account, month))}>
      <SearchBox value={query} onChange={setQuery} placeholder="Find a task, a person or a note" autoFocus={phone} />
    </div>
  )
  const step = older || newer ? (dir: 1 | -1) => {
    const c = near(dir)
    if (m && c) show(pickOf(m, c))
  } : null

  const panel =
    m && cell ? (
      <CheckPanel
        m={m}
        cell={cell}
        siblings={phone ? [] : cells.filter((c) => c.day === cell.day)}
        detail={detail.data}
        failed={detail.failed}
        retry={detail.retry}
        tab={ask.tab}
        onTab={(tab) => setAsk({ tab })}
        onPick={(p) => show(p)}
        onReach={reach}
        onStep={step}
        stepReach={(dir) => reach(near(dir))}
        mark={mark}
        review={review}
        onFind={(itemId, day) => {
          show({ storeId: m.stores[cell.s].id, day, kind: cell.kind }, { tab: "tasks" })
          setMark(itemId)
        }}
        onPhoto={(id) => {
          const p = detail.data?.photos.find((x) => x.id === id)
          const old = detail.data?.oldPhotos.find((x) => x.id === id)
          const base = { storeId: m.stores[cell.s].id, store: m.stores[cell.s].name, kind: cell.kind }
          if (p) setBig({ ...base, itemId: p.itemId, task: p.task, shot: { id, day: cell.day, by: p.by, at: p.at, review: p.review, reviewNote: p.reviewNote } })
          else if (old) setBig({ ...base, itemId: "", task: old.section, shot: { id, day: cell.day, by: "", at: "", review: null, reviewNote: null } })
        }}
      />
    ) : m ? (
      <p className="ckh-quiet">{ask.kind ? "There was no check to open on that day." : "Nothing has been checked yet."}</p>
    ) : read.failed ? null : (
      <PanelSkeleton />
    )

  const head = <MonthHead month={month} first={data.month.firstMonth} last={last} onMonth={onMonth} onReach={(to) => void ensure(monthKey(account, to), FRESH_MS)} />
  const list = read.failed ? (
    <>
      {head}
      <TryAgain onRetry={read.retry}>That month did not load.</TryAgain>
    </>
  ) : searching && m ? (
    <Found
      key={month}
      m={m}
      hits={hits}
      query={query}
      failed={words.failed}
      picked={pick}
      onHit={(h) => {
        show(h.pick, { tab: "tasks" })
        setMark(h.item)
      }}
      onReach={reachPick}
      onRetry={words.retry}
      onMonth={onMonth}
    />
  ) : ask.view === "prob" && m ? (
    <Problems
      key={`${month}${store}`}
      m={m}
      cells={cells}
      fixes={fixRows(notes, store)}
      picked={phone ? null : pick}
      onPick={(p) => show(p, { tab: "tasks" })}
      onReach={reach}
      onFix={(row) => void onFix(row)}
      onNote={(row) => {
        show({ storeId: row.latest.storeId, day: row.latest.day, kind: row.latest.kind }, { tab: "tasks" })
        setMark(row.latest.task)
      }}
      onMonth={onMonth}
    />
  ) : (
    <>
      {head}
      <Calendar key={month} month={month} today={data.month.today} cells={m ? cells : null} picked={ask.day ?? pick?.day ?? null} onDay={onDay} onReach={(day) => m && reachPick(pickOnDay(m, store, day, pick))} />
      {phone && m && (ask.day ?? pick) && <DayChecks m={m} day={ask.day ?? pick!.day} cells={cells.filter((c) => c.day === (ask.day ?? pick!.day))} onPick={(p) => show(p, { tab: "tasks" })} onReach={reach} />}
    </>
  )

  return (
    <div className="ckh">
      <div className="ckh-top">
        <div className="ckh-answer">
          <Answer>
            {sentence ? (
              <>
                <b>{sentence.lead}</b> {sentence.rest}
              </>
            ) : (
              "Reading that month."
            )}
          </Answer>
        </div>
        {!phone && search}
      </div>
      <div className="ckh-bar">
        <div className="ckh-views">
          <Reach on={() => void ensure(photosKey(account, month))}>
            <Tabs items={VIEWS} active={ask.view} onSelect={onView} label="View" />
          </Reach>
          {phone && (
            <button
              type="button"
              className={`ckh-ic is-line${finding ? " is-on" : ""}`}
              aria-label={finding ? "Close search" : "Search"}
              aria-expanded={finding}
              onClick={() => {
                if (finding) setQuery("")
                setFinding(!finding)
              }}
            >
              <Icon name={finding ? "x" : "find"} />
            </button>
          )}
        </div>
        {phone && finding && <div className="ckk-in">{search}</div>}
        {stores.length > 1 && <Tabs items={[{ key: "all", label: "All" }, ...stores.map((s) => ({ key: s.id, label: s.name }))]} active={store ?? "all"} onSelect={onStore} label="Store" />}
      </div>
      {wall ? (
        <div className="ckh-wallbox">
          {head}
          {m && <PhotoWall key={`${month}${store}`} m={m} store={store} onOpen={setBig} />}
        </div>
      ) : (
        <Split
          list={list}
          open={open}
          title={title}
          onClose={() => {
            setOpen(false)
            // The day stays picked; a reload does not open the check again.
            setAsk({ day: pick?.day ?? ask.day, kind: null, at: null })
          }}
        >
          {panel}
          {phone && !big && bar}
        </Split>
      )}
      {big && <PhotoViewer key={big.shot.id} account={account} open={big} review={review} bar={bar} onClose={() => setBig(null)} />}
      {!big && !(phone && open) && bar}
    </div>
  )
}
