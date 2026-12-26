import type { Far } from "@/lib/checks/count-far"
import type { CrewCountView } from "@/lib/checks/count-view"
import type { ChangeWhy } from "@/lib/inventory/count-changes"
import type { CountWeekPick } from "@/lib/inventory/count-week"
import { sameValues } from "@/components/count-flow/numbers"
import { pickedWeek, requestIdFor, withUnanswered, type CountApi, type CountSaveLike, type CountSaveResult } from "@/components/count-flow/api"

/**
 * What the crew phone has entered and the server has not answered for yet.
 *
 * The screens never wait for a save. An item is put here, shows as done at
 * once, and is sent from here one at a time, in order. What is still waiting
 * is also written on the phone (`localStorage`), so a dropped signal, a
 * reload or a closed tab loses nothing: opening the link again and entering
 * the PIN sends it.
 *
 * Nothing here can overwrite someone else. Every save names what this phone
 * last saw on the server (`was`) and one tap's id (`requestId`), the rules in
 * `count-core.ts`: it lands only on that, and only once however often it is
 * tried. A save the server turns down (someone else changed the item, or the
 * inventory was sent meanwhile) is kept in `kept` with its numbers, shown on
 * the item, and never sent again by itself.
 */

/** How long a request may go without an answer before it counts as no signal. */
const SAVE_WAIT_MS = 15_000
const FINISH_WAIT_MS = 60_000
/** The wait before trying again, longer each time. */
const RETRY_MS = [2_000, 4_000, 8_000, 15_000, 20_000]

export type Pending = {
  kind: "save" | "change"
  /** null takes the item back to "not done" (Undo). */
  values: number[] | null
  /** What the server held for the item when this was entered. */
  was: number[] | null
  id: string
  /** This phone's earlier tries for the item that got no answer. */
  lost: string[]
  why?: ChangeWhy
}

export type Kept = { values: number[]; why: "moved" | "closed" | "refused"; error?: string }

export type SyncState = {
  view: CrewCountView
  /** What the server holds, item by item. */
  server: Record<string, number[]>
  countId: string | null
  pick: CountWeekPick | null
  pending: Record<string, Pending>
  kept: Record<string, Kept>
  /** Send was tapped and the server has not said it is in yet. */
  finishing: boolean
  /** The last try got no answer. */
  offline: boolean
  /** Why the server would not take the inventory, in its own words. */
  finishError: string
  weekError: string
  /** This phone sent it: when, for how many items, and for which week. */
  sentAt: { at: number; items: number; endDay: string | null } | null
  /** Someone else sent it while this phone was entering. */
  closedByOther: boolean
  /** Numbers left on the phone from a week that is over: never sent into the wrong week. */
  oldWeek: string | null
}

type Stored = { v: 1; endDay: string | null; countId: string | null; pick: CountWeekPick | null; pending: Record<string, Pending>; kept: Record<string, Kept>; finishing: boolean }
type Box = Pick<Storage, "getItem" | "setItem" | "removeItem">
type Hooks = {
  onSignedOut: () => void
  onBack: (items: number, sent: boolean) => void
  /** An item entered for the first time is on the server. */
  onFirst: (item: string, values: number[], countId: string) => void
}

const keyFor = (code: string) => `inventory.${code}`

function readStored(box: Box | null, code: string): Stored | null {
  try {
    const s = JSON.parse(box?.getItem(keyFor(code)) ?? "null") as Stored | null
    return s && s.v === 1 && s.pending && s.kept ? s : null
  } catch {
    return null
  }
}

/** How many items this phone still has to send for a store: said before the PIN. */
export function waitingOnPhone(box: Box | null, code: string): number {
  const s = readStored(box, code)
  return s ? Object.keys(s.pending).length : 0
}

const serverOf = (v: CrewCountView) => Object.fromEntries(v.items.flatMap((i) => (i.values ? [[i.id, i.values]] : [])))

function without<T>(from: Record<string, T>, id: string): Record<string, T> {
  const { [id]: _gone, ...rest } = from
  return rest
}

/** Every item's numbers as this phone shows them: the server's, with what is waiting on top. */
export function shownValues(s: Pick<SyncState, "server" | "pending">): Record<string, number[]> {
  const out = { ...s.server }
  for (const [id, p] of Object.entries(s.pending)) {
    if (p.values) out[id] = p.values
    else delete out[id]
  }
  return out
}

class NoAnswer extends Error {}

/** The call's answer, or `NoAnswer` when the network failed or took too long. */
async function answered<T>(call: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([call, new Promise<never>((_, no) => (timer = setTimeout(() => no(new NoAnswer()), ms)))])
  } catch {
    throw new NoAnswer()
  } finally {
    clearTimeout(timer)
  }
}

/** The calls the screens need, from the crew routes or the owner's actions, with "the server is having trouble, try again" told apart from a refusal. */
export type CrewCountApi = Omit<CountApi, "save" | "change" | "finish"> & {
  save: (i: Parameters<CountApi["save"]>[0]) => Promise<CountSaveResult & { again?: boolean }>
  change: (i: Parameters<NonNullable<CountApi["change"]>>[0]) => Promise<CountSaveLike & { again?: boolean }>
  finish: (countId: string) => Promise<Awaited<ReturnType<CountApi["finish"]>> & { again?: boolean }>
  /** Whether what was just saved is far from last time: one word, never an amount. */
  far?: (countId: string, item: string, values: number[]) => Promise<Far | null>
  /** Tells the owner more of an item is needed. False when that did not go through. Left out for the owner. */
  ask?: (item: string) => Promise<boolean>
}

export class CountSync {
  private state: SyncState
  private hooks: Partial<Hooks> = {}
  private listeners = new Set<() => void>()
  private live = false
  private running = false
  private wantRefresh = false
  private wantWeek: CountWeekPick | null = null
  private timer: ReturnType<typeof setTimeout> | null = null
  private tries = 0
  /** Items that landed since the signal went, for "Back online". */
  private landed = 0
  private landedSend = false
  /** Ids that have been sent at least once: they may have landed even with no answer. */
  private tried = new Set<string>()
  private wasOffline = false
  /** Asks for a finished inventory to go by itself: whether nobody touched the phone since, and for how long the server must have been still. */
  private alone: { quiet: () => boolean; still: number } | null = null
  /** When a read last found the server holding something this phone did not know. */
  private changedAt = 0
  /** The inventory this page sent as it was being closed. */
  private left: string | null = null
  /** The week was read again since the signal went. */
  private weekChecked = false

  constructor(
    private code: string,
    view: CrewCountView,
    private api: CrewCountApi,
    private box: Box | null,
  ) {
    this.state = {
      view, server: serverOf(view), countId: view.countId, pick: null, pending: {}, kept: {},
      finishing: false, offline: false, finishError: "", weekError: "", sentAt: null, closedByOther: false, oldWeek: null,
    }
    this.restore(view)
  }

  private restore(view: CrewCountView) {
    const s = readStored(this.box, this.code)
    if (!s) return
    const week = pickedWeek(view.week, s.pick)
    const sameCount = Boolean(s.countId) && (s.countId === view.countId || s.countId === view.weekDone?.countId)
    if (!sameCount && s.endDay && week && s.endDay !== week.endDay) {
      this.state.oldWeek = Object.keys(s.pending).length ? s.endDay : null
      this.keep()
      return
    }
    const known = new Set(view.items.map((i) => i.id))
    const only = <T,>(r: Record<string, T>) => Object.fromEntries(Object.entries(r).filter(([id]) => known.has(id)))
    this.state = {
      ...this.state,
      pending: only(s.pending),
      kept: only(s.kept),
      // A pick only matters while no count is open.
      pick: view.countId ? null : s.pick,
      countId: view.countId ?? (view.weekDone ? null : s.countId),
      finishing: s.finishing && !view.weekDone,
      view: view.countId ? view : { ...view, week },
    }
    for (const p of Object.values(this.state.pending)) this.tried.add(p.id)
    this.keep()
  }

  // ------------------------------------------------------------ for React

  subscribe = (fn: () => void) => {
    this.listeners.add(fn)
    return () => void this.listeners.delete(fn)
  }
  get = () => this.state
  /** Who hears that the signal is back, or that the PIN has timed out. */
  listen(hooks: Hooks) {
    this.hooks = hooks
  }

  private set(part: Partial<SyncState>) {
    this.state = { ...this.state, ...part }
    this.keep()
    for (const fn of this.listeners) fn()
  }

  /** Writes what is waiting on the phone, or clears it once nothing is. */
  private keep() {
    const { pending, kept, finishing, countId, pick, view } = this.state
    try {
      if (!Object.keys(pending).length && !Object.keys(kept).length && !finishing) this.box?.removeItem(keyFor(this.code))
      else this.box?.setItem(keyFor(this.code), JSON.stringify({ v: 1, endDay: view.week?.endDay ?? null, countId, pick, pending, kept, finishing } satisfies Stored))
    } catch {
      // Private mode or a full phone: it still sends from this page.
    }
  }

  // ------------------------------------------------------------ the page's life

  start() {
    this.live = true
    // The owner's page knows a sent week only by who and when: what was sent, and what can be changed on it, is asked for.
    const { weekDone } = this.state.view
    if (weekDone && !weekDone.countId) this.wantRefresh = true
    void this.run()
  }
  stop() {
    this.live = false
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
  }
  /** The phone says it lost, or found, its signal. */
  signal(on: boolean) {
    if (!on) return this.lostSignal()
    this.tries = 0
    this.wantRefresh = true
    void this.run()
  }
  refresh() {
    this.wantRefresh = true
    void this.run()
  }

  // ------------------------------------------------------------ what a person does

  /** Enters an item. `null` puts it back to "not done". Answers at once; the sending happens behind. */
  put(item: string, values: number[] | null, change?: ChangeWhy) {
    const { server, pending, kept } = this.state
    const had = pending[item]
    const was = had ? had.was : (server[item] ?? null)
    const lost = had ? (this.tried.has(had.id) ? withUnanswered(had.lost, had.id) : had.lost) : []
    // Undo of something that never left the phone: nothing to tell the server.
    if (values === null && was === null && !lost.length) return this.set({ pending: without(pending, item), kept: without(kept, item) })
    const next: Pending = {
      kind: change ? "change" : "save",
      values,
      was,
      id: requestIdFor(null, "").id,
      lost,
      ...(change ? { why: change } : {}),
    }
    this.set({ pending: { ...pending, [item]: next }, kept: without(kept, item), finishError: "", ...(change ? {} : { sentAt: null }) })
    this.tries = 0
    void this.run()
  }
  /** Lets go of numbers the server turned down. */
  dropKept(item: string) {
    this.set({ kept: without(this.state.kept, item) })
  }
  dismiss() {
    this.set({ closedByOther: false, oldWeek: null })
  }
  finish() {
    this.set({ finishing: true, finishError: "" })
    this.tries = 0
    void this.run()
  }
  /** Every item is on the server and nothing here is waiting or turned down. */
  private whole(): string | null {
    const { view, server, countId, pending, kept, finishing } = this.state
    const ok = !finishing && !view.weekDone && !Object.keys(pending).length && !Object.keys(kept).length && view.items.length > 0 && view.items.every((i) => server[i.id])
    return ok ? countId : null
  }
  /**
   * Sends a finished inventory nobody is touching. The server is read first:
   * it goes only if it is still whole and no other phone changed it in the
   * last `still` ms. Anything else, no signal included, sends nothing.
   */
  sendAlone(quiet: () => boolean, still: number) {
    if (!this.whole()) return
    this.alone = { quiet, still }
    void this.run()
  }
  /**
   * The page is closing on a finished inventory. There is no time to read the
   * server or to hear its answer, and nothing is left on the phone to send
   * later: opened again, it is either sent or as it was.
   */
  sendLeaving() {
    const id = this.whole()
    if (!id) return
    this.left = id
    this.api.finish(id).catch(() => {})
  }
  pickWeek(to: CountWeekPick) {
    this.set({ weekError: "" })
    if (!this.state.countId && !this.running) return this.set({ pick: to, view: { ...this.state.view, week: pickedWeek(this.state.view.week, to) } })
    this.wantWeek = to
    void this.run()
  }

  // ------------------------------------------------------------ sending

  private lostSignal() {
    this.wasOffline = true
    this.weekChecked = false
    if (!this.state.offline) this.set({ offline: true })
  }
  private gotAnswer() {
    if (this.state.offline) this.set({ offline: false })
  }
  private later() {
    if (!this.live) return
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => void this.run(), RETRY_MS[Math.min(this.tries++, RETRY_MS.length - 1)])
  }

  /** One worker: the saves in order, then the week, then sending, then reading the list again. */
  private async run(): Promise<void> {
    if (this.running || !this.live) return
    this.running = true
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    // Items the server had trouble with this round: the rest still go.
    const trouble = new Set<string>()
    try {
      while (this.live) {
        const next = Object.entries(this.state.pending).find(([id]) => !trouble.has(id))
        if (next) {
          if (!(await this.send(next[0], next[1]))) trouble.add(next[0])
          // Several in a row is the server, not the item: wait instead of knocking with every one.
          if (trouble.size >= 3) return this.later()
        } else if (trouble.size) {
          return this.later()
        } else if (this.wantWeek) {
          await this.sendWeek(this.wantWeek)
        } else if (this.state.finishing) {
          if (!(await this.sendFinish())) return this.later()
        } else if (this.alone) {
          const { quiet, still } = this.alone
          this.alone = null
          if ((await this.read()) && quiet() && this.whole() && Date.now() - this.changedAt >= still) this.set({ finishing: true, finishError: "" })
        } else if (this.wantRefresh) {
          this.wantRefresh = false
          await this.read()
        } else break
      }
      if (this.wasOffline && !this.state.offline) {
        this.wasOffline = false
        if (this.landed || this.landedSend) this.hooks.onBack?.(this.landed, this.landedSend)
      }
      this.landed = 0
      this.landedSend = false
    } catch (e) {
      if (!(e instanceof NoAnswer)) throw e
      // The next try finds out whether the signal is back, even with nothing left to send.
      this.wantRefresh = true
      this.alone = null
      this.lostSignal()
      this.later()
    } finally {
      this.running = false
    }
  }

  private signedOut() {
    this.stop()
    this.hooks.onSignedOut?.()
  }

  /** Sends one item. False when the server had trouble and it should go again later. */
  private async send(item: string, p: Pending): Promise<boolean> {
    // The first entry opens the count, in the week the server is in now. After
    // time without signal that may no longer be the week it was entered for.
    if (p.kind === "save" && !this.state.countId && this.wasOffline && !this.weekChecked) {
      const week = this.state.view.week?.endDay
      await this.read()
      if (!this.live) return true
      this.weekChecked = true
      const now = this.state.view.week?.endDay
      if (week && now && week !== now) {
        this.set({ pending: {}, finishing: false, oldWeek: week })
        return true
      }
    }
    const s = this.state
    this.tried.add(p.id)
    const base = { countItemId: item, was: p.was, requestId: p.id, ...(p.lost.length ? { unanswered: p.lost } : {}) }
    const sentCount = s.view.weekDone?.countId
    let r: Awaited<ReturnType<CrewCountApi["save"]>> | Awaited<ReturnType<CrewCountApi["change"]>>
    if (p.kind === "change") {
      if (!sentCount || !p.values) {
        this.turnedDown(item, p, "closed")
        return true
      }
      r = await answered(this.api.change({ ...base, countId: sentCount, values: p.values, why: p.why ?? "wrong" }), SAVE_WAIT_MS)
    } else {
      r = await answered(this.api.save({ ...base, countId: s.countId, values: p.values, ...(!s.countId && s.pick ? { week: s.pick } : {}) }), SAVE_WAIT_MS)
    }
    if (!this.live) return true
    this.gotAnswer()
    if (r.ok) {
      this.tries = 0
      this.landed += 1
      this.saved(item, p, "countId" in r ? r.countId : null)
      return true
    }
    if (r.signedOut) {
      this.signedOut()
      return true
    }
    if (r.again) return false
    if (r.closed || r.weekDone) {
      if (p.kind === "change") {
        this.turnedDown(item, p, "refused", r.error)
        this.wantRefresh = true
      } else await this.closed()
      return true
    }
    this.turnedDown(item, p, r.moved ? "moved" : "refused", r.error)
    // What the item holds now is read before anything else is sent.
    await this.read()
    return true
  }

  private saved(item: string, p: Pending, countId: string | null) {
    const { server, pending, view } = this.state
    const now = pending[item]
    const mine = now?.id === p.id
    this.set({
      server: p.values ? { ...server, [item]: p.values } : without(server, item),
      // Entered again while this was on its way: the newer one now lands on this one.
      pending: mine || !now ? without(pending, item) : { ...pending, [item]: { ...now, was: p.values } },
      ...(countId ? { countId, pick: null } : {}),
      ...(p.kind === "change"
        ? { view: { ...view, items: view.items.map((i) => (i.id === item ? { ...i, changed: true, sent: i.changed ? (i.sent ?? null) : p.was } : i)) } }
        : {}),
    })
    if (mine && p.kind === "save" && p.was === null && p.values && this.state.countId) this.hooks.onFirst?.(item, p.values, this.state.countId)
  }

  private turnedDown(item: string, p: Pending, why: Kept["why"], error?: string) {
    const now = this.state.pending[item] ?? p
    this.set({
      pending: without(this.state.pending, item),
      kept: now.values ? { ...this.state.kept, [item]: { values: now.values, why, ...(error ? { error } : {}) } } : this.state.kept,
      // Nothing is sent over a number somebody has to look at first.
      finishing: false,
    })
  }

  /** The inventory was sent from somewhere else: what this phone still held is kept to look at. */
  private async closed() {
    const { pending, kept, countId, finishing } = this.state
    const left = Object.entries(pending).filter(([, p]) => p.kind === "save")
    // This phone's own Send can land without its answer arriving.
    const own = finishing && !left.length ? countId : null
    this.set({
      pending: Object.fromEntries(Object.entries(pending).filter(([, p]) => p.kind !== "save")),
      kept: { ...kept, ...Object.fromEntries(left.flatMap(([id, p]) => (p.values ? [[id, { values: p.values, why: "closed" as const }]] : []))) },
      finishing: false,
    })
    await this.read()
    if (own && this.state.view.weekDone?.countId === own) {
      this.landedSend = true
      this.set({ sentAt: this.sentNow(), closedByOther: false })
    } else this.set({ closedByOther: true })
  }

  private sentNow(): NonNullable<SyncState["sentAt"]> {
    return { at: Date.now(), items: Object.keys(this.state.server).length, endDay: this.state.view.week?.endDay ?? null }
  }

  private async sendWeek(to: CountWeekPick) {
    const { countId } = this.state
    if (!countId || !this.api.setWeek) {
      this.wantWeek = null
      return this.set({ pick: to, view: { ...this.state.view, week: pickedWeek(this.state.view.week, to) } })
    }
    const r = await answered(this.api.setWeek(countId, to), SAVE_WAIT_MS)
    if (!this.live) return
    this.gotAnswer()
    this.wantWeek = null
    if (r.ok) return this.set({ view: { ...this.state.view, week: r.week } })
    if (r.signedOut) return this.signedOut()
    this.set({ weekError: r.error })
    if (r.closed || r.weekDone) this.wantRefresh = true
  }

  /** False when the server had trouble and Send should go again. */
  private async sendFinish(): Promise<boolean> {
    const { countId } = this.state
    if (!countId) {
      this.set({ finishing: false })
      return true
    }
    const r = await answered(this.api.finish(countId), FINISH_WAIT_MS)
    if (!this.live) return true
    this.gotAnswer()
    if (r.ok) {
      this.landedSend = true
      this.tries = 0
      this.set({ finishing: false, finishError: "", sentAt: this.sentNow() })
      this.wantRefresh = true
      return true
    }
    if (r.signedOut) {
      this.signedOut()
      return true
    }
    // Busy or down: it stays on its way, and what went wrong is said until it lands.
    if (r.again) {
      this.set({ finishError: r.error })
      return false
    }
    if (r.closed || r.weekDone) {
      await this.closed()
      return true
    }
    // A person is watching this one: say it, and leave Send to be tapped again.
    this.set({ finishing: false, finishError: r.error })
    return true
  }

  /** Reads the list again: other people's work, and whether it was sent. True when the server answered with it. */
  private async read(): Promise<boolean> {
    const v = await answered(this.api.refresh(), SAVE_WAIT_MS)
    if (!this.live) return false
    this.gotAnswer()
    if (v === "signed-out") {
      this.signedOut()
      return false
    }
    if (!v) return false
    const server = serverOf(v)
    if (v.items.some((i) => !sameValues(server[i.id], this.state.server[i.id]))) this.changedAt = Date.now()
    const own = this.left !== null && v.weekDone?.countId === this.left && !this.state.sentAt ? this.sentNow() : null
    const { countId, pick, sentAt, pending } = this.state
    const gone = Boolean(countId) && v.countId !== countId
    // The week turned over, or someone sent it, with numbers still waiting here: `send` finds out item by item.
    this.set({
      view: v.countId ? v : { ...v, week: pickedWeek(v.week, pick) },
      server,
      countId: v.countId ?? (Object.values(pending).some((p) => p.kind === "save") ? countId : null),
      ...(own ? { sentAt: own } : gone && v.weekDone && !sentAt ? { closedByOther: true } : {}),
    })
    return true
  }
}
