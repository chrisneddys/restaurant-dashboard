"use client"

import "@/styles/counter-checks-crew.css"

import dynamic from "next/dynamic"
import { useEffect, useLayoutEffect, useOptimistic, useRef, useState, type KeyboardEvent, type ReactNode } from "react"
import { LoadingBlock, Section, usePageChrome } from "@/components/counter"
import { useUrlParam } from "@/components/counter/keep/use-url-param"
import { useOnPhone } from "@/components/counter/shell/use-surface"
import { Answer, Button, Tabs, useAct } from "@/components/counter/ui"
import { getLatestFromHarri } from "@/lib/counter/actions/checks-crew"
import type { CrewPageData, CrewPageSections } from "@/lib/counter/adapters/checks-crew"
import type { SectionSources } from "@/lib/counter/adapters/types"
import { agoWords, findPeople, fullName, isOn, isStuck, listWords, patchPeople, type CrewPerson } from "@/lib/checks/crew-people"
import { ChecksHead } from "../checks-head"
import { Face, Icon, PickRow, SearchBox, Split, useSay } from "../kit"
import { AddPane } from "./add-pane"
import { CrewIcon, type Save } from "./crew-bits"
import { CrewSkeleton } from "./crew-skeleton"

const loadPerson = () => import("./person-pane")
// A phone opens on the list, so the person behind a row is their own file.
const PersonPane = dynamic(() => loadPerson().then((m) => m.PersonPane), { loading: () => <LoadingBlock /> })

/**
 * Store checks, Crew & PINs. Everyone at every store in one list, with the
 * picked person beside it: their PIN (hidden until asked for), a text or an
 * email that sends it, their details, what they can do, and the last 14 days.
 * Store tabs, the search and the picked person never go back to the server.
 */
export function ChecksCrewClient({ sections }: { sections: SectionSources<CrewPageSections> }) {
  usePageChrome({ leaf: "Crew & PINs" })
  return (
    <>
      <ChecksHead sub="" />
      <Section bare keep title="Crew & PINs" data={sections.crew} placeholder={<CrewSkeleton />}>
        {(d) => <Crew data={d} />}
      </Section>
    </>
  )
}

/** The rows shown before "Show all". */
const TOP = 8

function sayCrew(people: CrewPerson[], storeName: string | undefined): ReactNode {
  const on = people.filter(isOn)
  const stuck = on.filter(isStuck)
  const names = stuck.map((p) => p.firstName)
  return (
    <>
      <b>
        {on.length} {on.length === 1 ? "person" : "people"} can sign in{storeName ? ` at ${storeName}` : ""}.
      </b>{" "}
      {stuck.length === 0
        ? on.length > 0 && "Everyone has a phone or email for their PIN."
        : stuck.length === 1
          ? `${names[0]} has no phone or email, so there is no way to send a PIN.`
          : `${stuck.length > 3 ? `${stuck.length} of them` : listWords(names)} have no phone or email, so there is no way to send their PINs.`}
    </>
  )
}

function Crew({ data }: { data: CrewPageData }) {
  const phone = useOnPhone()
  const [people, mark] = useOptimistic(data.people, patchPeople)
  const [storeParam, setStoreParam] = useUrlParam("store")
  const [personId, setPersonId] = useUrlParam("person")
  const [search, setSearch] = useState("")
  const [all, setAll] = useState(false)
  const [pins, setPins] = useState(false)
  /** The name to start with while someone is being added; null when nobody is. */
  const [adding, setAdding] = useState<string | null>(null)
  /** Someone just added, found by their PIN when the new list arrives. */
  const [added, setAdded] = useState<{ storeId: string; pin: string } | null>(null)
  const { act, stateOf } = useAct()
  const { say, fail, bar } = useSay()
  useEffect(() => void loadPerson(), [])

  const store = data.stores.find((s) => s.id === storeParam)
  const storeId = store?.id ?? ""
  const list = findPeople(people, storeId, search)
  const working = list.filter(isOn)
  // People who are switched off wait behind "Show all", unless they are searched for.
  const shown = all || search.trim() ? list : working.length > 0 ? working.slice(0, TOP) : list.slice(0, TOP)
  const justAdded = added ? people.find((p) => p.spots.some((s) => s.storeId === added.storeId && s.pin === added.pin)) : undefined
  const asked = justAdded ?? people.find((p) => p.spots.some((s) => s.crewId === personId))
  const picked = asked ?? (phone ? undefined : (shown[0] ?? findPeople(people, storeId, "")[0]))

  const save: Save = (key, work, o = {}) => {
    let own: string | undefined
    act(
      key,
      async () => {
        const r = await work()
        if (r.ok && o.ownWords) own = r.message
        return r
      },
      {
        optimistic: o.patch ? () => mark(o.patch!) : undefined,
        onDone: () => {
          o.onDone?.()
          if (o.said) say(own ?? o.said, o.undo)
        },
        onFailed: (error) => {
          o.onFailed?.()
          fail(error === "network" ? "That didn’t save. Check your connection and try again." : error)
        },
      },
    )
  }

  const pick = (id: string) => {
    setAdding(null)
    setAdded(null)
    setPersonId(id)
  }
  const pickStore = (id: string) => {
    setStoreParam(id)
    // The open person stays open only if they work at the store just picked.
    if (id && asked && !asked.spots.some((s) => s.storeId === id)) pick("")
  }
  const startAdding = (name = "") => {
    setSearch("")
    setAdded(null)
    setAdding(name)
  }
  const move = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0
    if (!step || phone || !(e.target instanceof HTMLElement) || !e.target.classList.contains("ckk-row")) return
    const rows = [...e.currentTarget.querySelectorAll<HTMLElement>(".ckk-row")]
    const next = rows[rows.indexOf(e.target) + step]
    if (!next) return
    e.preventDefault()
    next.focus()
    next.click()
  }

  const open = phone && (adding !== null || Boolean(asked))
  const find = <SearchBox value={search} onChange={setSearch} placeholder="Find someone" />
  const tabs = data.stores.length > 1 && (
    <Tabs label="Store" active={storeId} onSelect={pickStore} items={[{ key: "", label: "All" }, ...data.stores.map((s) => ({ key: s.id, label: s.name }))]} />
  )
  const harri = <HarriButton data={data} storeId={storeId} onTrouble={fail} />

  const rows = (
    <PeopleRows
      list={list}
      shown={shown}
      storeId={storeId}
      pins={pins}
      search={search.trim()}
      current={phone || adding !== null ? undefined : picked?.id}
      onPins={() => setPins((v) => !v)}
      onAll={() => setAll(true)}
      onPick={(p) => pick((p.spots.find((s) => s.storeId === storeId) ?? p.spots[0]).crewId)}
      onAdd={startAdding}
      onKeyDown={move}
    />
  )

  return (
    <div className="cwc">
      <div className="cwc-top">
        <Answer>{sayCrew(findPeople(people, storeId, ""), store?.name)}</Answer>
        {!phone && find}
      </div>
      {phone ? (
        <>
          <div className="cwc-find">
            {find}
            <Button variant="primary" className="cwc-plus" aria-label="Add someone" onClick={() => startAdding()}>
              <Icon name="plus" />
            </Button>
          </div>
          {tabs}
          {harri}
        </>
      ) : (
        <div className="cwc-bar">
          {tabs}
          <span className="cwc-bar__gap" />
          {harri}
          <Button variant="primary" onClick={() => startAdding()}>
            <Icon name="plus" />
            Add someone
          </Button>
        </div>
      )}
      <Split
        narrow
        open={open}
        title="Crew & PINs"
        onClose={() => {
          setAdding(null)
          setAdded(null)
          setPersonId("")
        }}
        list={rows}
      >
        {adding !== null ? (
          <AddPane
            stores={data.stores}
            store={storeId}
            people={people}
            startName={adding}
            save={save}
            state={stateOf("add")}
            onAdded={(who) => {
              setAdding(null)
              setAdded(who)
              setAll(true)
            }}
            onClose={phone ? undefined : () => setAdding(null)}
          />
        ) : picked ? (
          <PersonPane
            key={picked.id}
            person={picked}
            people={people}
            store={storeId}
            days={data.days}
            emailReady={data.emailReady}
            fresh={picked === justAdded}
            save={save}
            stateOf={stateOf}
          />
        ) : (
          <p className="cwc-none">Nobody here yet. Get the latest from Harri, or add someone.</p>
        )}
        {/* On a phone the open person covers the page, so the bar has to be inside it. */}
        {open && bar}
      </Split>
      {!open && bar}
    </div>
  )
}

function PeopleRows({
  list,
  shown,
  storeId,
  pins,
  search,
  current,
  onPins,
  onAll,
  onPick,
  onAdd,
  onKeyDown,
}: {
  list: CrewPerson[]
  shown: CrewPerson[]
  storeId: string
  pins: boolean
  search: string
  current: string | undefined
  onPins: () => void
  onAll: () => void
  onPick: (p: CrewPerson) => void
  onAdd: (name: string) => void
  onKeyDown: (e: KeyboardEvent<HTMLDivElement>) => void
}) {
  const box = useGlide(shown.map((p) => p.id).join())
  const under = (p: CrewPerson): ReactNode => {
    if (isStuck(p)) return <span className="ckk-bad">No phone or email</span>
    if (!isOn(p)) return "Switched off"
    if (p.isNew) return <span className="ckk-good">New from Harri</span>
    const last = p.last ?? (p.longAgo ? "No checks this year" : "No checks yet")
    return storeId ? last : `${listWords(p.spots.map((s) => s.store))} · ${last}`
  }
  const pinOf = (p: CrewPerson) =>
    p.spots
      .filter((s) => s.pin && (!storeId || s.storeId === storeId))
      .map((s) => s.pin)
      .join(" / ")
  return (
    <div className="cwc-list" ref={box} onKeyDown={onKeyDown}>
      <div className="cwc-list__top">
        <b>
          {list.length} {list.length === 1 ? "person" : "people"}
        </b>
        <Button variant="quiet" className="cwc-quiet" aria-pressed={pins} onClick={onPins}>
          <CrewIcon name="eye" />
          {pins ? "Hide PINs" : "Show PINs"}
        </Button>
      </div>
      {shown.map((p, i) => (
        <div key={p.id} data-glide={p.id} className={isOn(p) ? undefined : "is-off"}>
          <PickRow
            index={i}
            lead={<Face name={fullName(p)} />}
            title={fullName(p)}
            sub={under(p)}
            end={pins && pinOf(p) ? <span className="cwc-lp ckk-in">{pinOf(p)}</span> : undefined}
            current={p.id === current}
            onClick={() => onPick(p)}
          />
        </div>
      ))}
      {list.length > shown.length && (
        <Button className="cwc-all" onClick={onAll}>
          Show all {list.length}
        </Button>
      )}
      {list.length === 0 && (
        <>
          <p className="cwc-none">{search ? `Nobody matches “${search}”.` : "Nobody here yet. Get the latest from Harri, or add someone."}</p>
          {search && (
            <Button className="cwc-all" onClick={() => onAdd(search[0].toUpperCase() + search.slice(1))}>
              <Icon name="plus" />
              Add {search}
            </Button>
          )}
        </>
      )}
    </div>
  )
}

/** Rows slide to their new place when a tab, a search or a save changes the order. Transform only. */
function useGlide(order: string) {
  const box = useRef<HTMLDivElement>(null)
  const was = useRef<Map<string, number>>(new Map())
  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    const css = getComputedStyle(el)
    // The same token as every other move: 0 when the owner asked for less motion.
    const duration = parseFloat(css.getPropertyValue("--ct-dur-spring")) || 0
    const now = new Map<string, number>()
    for (const row of el.querySelectorAll<HTMLElement>("[data-glide]")) {
      const id = row.dataset.glide!
      const top = row.offsetTop
      now.set(id, top)
      const from = was.current.get(id)
      if (duration > 0 && from !== undefined && from !== top && typeof row.animate === "function") {
        row.animate([{ transform: `translateY(${from - top}px)` }, { transform: "none" }], { duration, easing: css.getPropertyValue("--ct-ease") || "ease-out" })
      }
    }
    was.current = now
  }, [order])
  return box
}

type SyncState = { busy: string } | { news: string; every: boolean } | null

/** Asks Harri store by store, then says who is new and who is gone. */
function HarriButton({ data, storeId, onTrouble }: { data: CrewPageData; storeId: string; onTrouble: (text: string) => void }) {
  const [sync, setSync] = useState<SyncState>(null)
  const linked = data.harri.filter((h) => h.linked)
  const nameOf = (id: string) => data.stores.find((s) => s.id === id)?.name ?? "the store"
  const notLinked = data.harri.filter((h) => !h.linked && (!storeId || h.storeId === storeId)).map((h) => nameOf(h.storeId))

  const run = async () => {
    const news: string[] = []
    const trouble: string[] = []
    const silent: string[] = []
    for (const h of linked) {
      setSync({ busy: nameOf(h.storeId) })
      const r = await getLatestFromHarri({ storeId: h.storeId }).catch(() => ({ ok: false as const, error: "no answer" }))
      if (!r.ok) {
        silent.push(nameOf(h.storeId))
        continue
      }
      const some = (names: string[]) => (names.length > 3 ? `${names.length} people` : listWords(names))
      const are = (names: string[]) => (names.length === 1 ? "is" : "are")
      if (r.added.length) news.push(`${some(r.added)} ${are(r.added)} new at ${r.store}`)
      if (r.gone.length) news.push(`${some(r.gone)} ${are(r.gone)} gone from ${r.store}`)
      if (r.note) trouble.push(`${r.store}: ${r.note}`)
    }
    if (silent.length) trouble.push(`${listWords(silent)} didn’t update. Try again.`)
    if (trouble.length) onTrouble(trouble.join(" "))
    setSync(silent.length === linked.length ? null : { news: news.length ? `${news.join(". ")}.` : "Nobody new, nobody gone", every: trouble.length === 0 })
  }

  if (linked.length === 0) return <p className="cwc-harri is-off">{data.stores.length > 1 ? "Your stores aren’t" : "This store isn’t"} linked to Harri</p>
  // The store that has waited longest speaks for all of them.
  const times = linked.filter((h) => !storeId || h.storeId === storeId).map((h) => h.checkedMinAgo)
  const oldest = times.includes(null) ? null : Math.max(...times.map((t) => t ?? 0))
  const busy = sync !== null && "busy" in sync
  const done = sync !== null && "news" in sync
  const last = notLinked.length > 0 ? `${listWords(notLinked)} ${notLinked.length === 1 ? "isn’t" : "aren’t"} linked to Harri` : oldest === null ? "Not checked yet" : `Last checked ${agoWords(oldest)}`
  return (
    <button type="button" className="cwc-harri" aria-busy={busy || undefined} disabled={busy} onClick={run}>
      <span className={`cwc-harri__i${done ? " is-done" : ""}`} key={busy ? "busy" : done ? "done" : "idle"}>
        {busy ? <i className="cwc-spin" aria-hidden /> : done ? <Icon name="ok" /> : <CrewIcon name="sync" />}
      </span>
      <span aria-live="polite">
        <b>{busy ? "Checking Harri" : done ? (sync.every ? "Harri is up to date" : "Heard back from Harri") : "Get the latest from Harri"}</b>
        <small>{busy ? `Looking at ${sync.busy}` : done ? sync.news : last}</small>
      </span>
    </button>
  )
}
