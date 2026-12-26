import { getAccountStoreRows } from "@/lib/account-stores"
import { prisma } from "@/lib/prisma"
import { shortStoreName } from "@/lib/checks/names"
import { KEPT, stageWord } from "@/lib/counter/words"
import { STORE_COST } from "@/lib/counter/page-words"
import { count, money, pct, plural, pluralWord } from "@/lib/counter/format"
import {
  classify,
  guardSection,
  type StreamedSections,
} from "@/lib/counter/adapters/types"
import { mapReady, type SectionData } from "@/lib/counter/section-data"
import type { MListRow, QueueItem, Row } from "@/components/counter"

/**
 * New store — `P.newstore` (`docs/counter/counter-prototype.html`).
 *
 * ## The form has four fields and the action reads three
 *
 * `P.newstore` shows Store name, Address, Phone and **Lifecycle**
 * ("Pre-open · skip forecasting"). `createStoreSchema` accepts `name`,
 * `address` and `phone`. There is no lifecycle in it, so
 * `Store.lifecycleStage` takes its schema default — `pre_open` — on every
 * store ever created.
 *
 * That default is the right one. The control is still wrong: a select that
 * looks like a choice and is not read is worse than a sentence saying the
 * store starts pre-open, so the page says the sentence.
 *
 * ## Its three "what this switches on" notes check out
 *
 * Address does drive weather — all three stores are geocoded and
 * `StoreWeatherSignal` holds 21,216 rows — though the events half is dead
 * upstream, which the model health page reports. `lifecycleStage` is a real
 * stored column, read by `@/lib/store-lifecycle`, which is what stops a
 * pre-open store rendering as healthy. And rent and commissions do decide
 * whether the P&L is true.
 *
 * ## So the checklist is measured, not mocked
 *
 * The prototype's "before opening" table is six invented rows with invented
 * states. Every one is measurable on the stores that exist, and two of them
 * are opening, so the page shows the account's real readiness. A fictional
 * checklist on a create form teaches nothing; this one names the store.
 *
 * See `docs/counter/measurements/2026-08-29-new-store.md`.
 */

/** Both platforms' published default rates — a store on these has not been confirmed. */
const DEFAULT_UBER = 0.21
const DEFAULT_DOORDASH = 0.25

interface StoreReadiness {
  id: string
  name: string
  stage: string | null
  rent: number | null
  labor: number | null
  cogsTarget: number | null
  ratesConfirmed: boolean
  geocoded: boolean
  otterLinked: boolean
  harriLinked: boolean
}

interface NewStoreData {
  stores: StoreReadiness[]
  weatherRows: number
}

/* ── Load ─────────────────────────────────────────────────────────────── */

interface NewStoreInput {
  accountId: string
}

async function loadNewStore(input: NewStoreInput): Promise<NewStoreData> {
  const [stores, otter, harri, weatherRows] = await Promise.all([
    // The one store read a request makes (`@/lib/account-stores`): same
    // `accountId` filter, `name asc` order and every store.
    getAccountStoreRows(input.accountId),
    prisma.otterStore.findMany({
      where: { store: { accountId: input.accountId } },
      select: { storeId: true },
    }),
    prisma.harriBrand.findMany({
      where: { store: { accountId: input.accountId } },
      select: { storeId: true },
    }),
    prisma.storeWeatherSignal.count({ where: { store: { accountId: input.accountId } } }),
  ])

  const otterIds = new Set(otter.map((o) => o.storeId))
  const harriIds = new Set(harri.map((h) => h.storeId))

  return {
    stores: stores.map((s) => ({
      id: s.id,
      name: shortStoreName(s.name),
      stage: s.lifecycleStage,
      rent: s.fixedMonthlyRent,
      labor: s.fixedMonthlyLabor,
      cogsTarget: s.targetCogsPct,
      ratesConfirmed:
        s.uberCommissionRate !== DEFAULT_UBER ||
        s.doordashCommissionRate !== DEFAULT_DOORDASH,
      geocoded: s.latitude !== null,
      otterLinked: otterIds.has(s.id),
      harriLinked: harriIds.has(s.id),
    })),
    weatherRows,
  }
}

/* ── Shaping ──────────────────────────────────────────────────────────── */

export interface NewStoreForm {
  /** Stated rather than offered — the create action does not read a stage. */
  lifecycleNote: string
  meta: string
}

function formOf(d: NewStoreData): NewStoreForm {
  const preOpen = d.stores.filter((s) => s.stage === "pre_open").length

  return {
    meta: "three fields",
    lifecycleNote:
      // The create action reads no lifecycle field: every store starts pre-open and
      // the nightly model skips it until the stage is moved on.
      `A new store starts as "${stageWord("pre_open")}" and gets no forecast until you change the ` +
      `stage in its file. ${count(preOpen)} of ${count(d.stores.length)} ` +
      `stores ${pluralWord(preOpen, "is", "are")} not open yet. ` +
      `Its dishes and add-ons start with the recipes your other stores use.`,
  }
}

export interface NewStoreSwitches {
  items: QueueItem[]
  meta: string
}

function switchesOf(d: NewStoreData): NewStoreSwitches {
  const geocoded = d.stores.filter((s) => s.geocoded).length
  const noRent = d.stores.filter((s) => s.rent === null)

  return {
    meta: "what each one is for",
    items: [
      {
        key: "address",
        tone: "warn",
        lead: "A",
        title: "The address turns on weather, once the store is on the map",
        body:
          `${count(geocoded)} of ${plural(d.stores.length, "store")} ${pluralWord(geocoded, "is", "are")} on the map, ` +
          `so the forecast knows ${pluralWord(geocoded, "its", "their")} weather. A new address is not placed ` +
          `by itself: ask for it to be done after you create the store.`,
      },
      {
        key: "lifecycle",
        tone: "warn",
        lead: "B",
        title: "The stage decides if there is a forecast",
        body:
          `A store that is not open yet gets no forecast. One that just opened starts from your other ` +
          `stores' pattern. An open store gets its own. Change it in the store's file when it opens.`,
      },
      {
        key: "money",
        tone: "bad",
        lead: "C",
        title: `Rent and app fees decide if ${KEPT} is right`,
        body:
          noRent.length === 0
            ? `Every store has a rent on file.`
            : `${noRent.map((s) => s.name).join(" and ")} ` +
              `${noRent.length === 1 ? "has" : "have"} no rent on file. From the day one opens, ${KEPT} ` +
              `reads high until the rent is in. Rent and app fees are in the store's file.`,
      },
    ],
  }
}

export interface NewStoreChecklist {
  rows: Row[]
  /** `P.storeedit.phone()`'s "Before it opens" list — one line per store. */
  phoneRows: MListRow[]
  meta: string
  note: string
}

function checklistOf(d: NewStoreData): NewStoreChecklist {
  const rows: Row[] = d.stores.map((s) => ({
    key: s.id,
    href: `/dashboard/stores/${s.id}`,
    ariaLabel: `Open ${s.name}'s store file`,
    cells: {
      store: s.name,
      stage: s.stage === "ready" ? stageWord(s.stage) : { v: stageWord(s.stage), cls: "hot" },
      rent: s.rent === null ? { v: "not set", cls: "hot" } : money(s.rent),
      labor:
        s.labor === null
          ? { v: "not set", cls: "hot" }
          : s.labor === 0
            ? { v: "$0", cls: "hot" }
            : money(s.labor),
      cogs:
        s.cogsTarget === null ? { v: "not set", cls: "hot" } : pct(s.cogsTarget, { scaled: true }),
      rates: s.ratesConfirmed ? "confirmed" : { v: "standard", cls: "hot" },
      otter: s.otterLinked ? "linked" : { v: "none", cls: "hot" },
      harri: s.harriLinked ? "linked" : { v: "none", cls: "hot" },
    },
  }))

  const zeroLabor = d.stores.filter((s) => s.labor === 0)

  const unsetOf = (s: NewStoreData["stores"][number]) =>
    [
      s.rent === null ? "rent" : null,
      s.labor === null ? STORE_COST.fixedPay.toLowerCase() : null,
      s.cogsTarget === null ? "food cost target" : null,
      s.ratesConfirmed ? null : "app fees",
      s.otterLinked ? null : "Otter",
      s.harriLinked ? null : "Harri",
    ].filter((x): x is string => x !== null)

  return {
    rows,
    phoneRows: d.stores.map((s) => {
      const unset = unsetOf(s)
      return {
        key: s.id,
        href: `/dashboard/stores/${s.id}`,
        title: s.name,
        detail: unset.length === 0 ? "everything on file" : unset.join(", "),
        value: unset.length === 0 ? "ready" : `${count(unset.length)} to set`,
        noteTone: (unset.length === 0 ? "up" : "down") as "up" | "down",
        note: stageWord(s.stage),
      }
    }),
    meta: `${count(d.stores.length)} stores`,
    note:
      // The zero-labor warning LEADS when it applies: a long note folds after
      // its first sentence, and this is the one line here that changes a P&L.
      (zeroLabor.length > 0
        ? `${zeroLabor.map((s) => s.name).join(" and ")} ${pluralWord(zeroLabor.length, "has", "have")} fixed pay set to $0. ` +
          `If someone there is on salary, enter it. `
        : `Your stores, and what each one still needs. `) +
      // Nothing tells a default rate from one read off a contract, so they are marked, not flagged.
      `App fees still at the standard rate are marked. Check them against your contracts.`,
  }
}

export interface NewStoreSections {
  form: SectionData<NewStoreForm>
  switches: SectionData<NewStoreSwitches>
  checklist: SectionData<NewStoreChecklist>
}

export function getNewStoreSectionPromises(
  input: NewStoreInput,
): StreamedSections<NewStoreSections> {
  const dataP = classify(() => loadNewStore(input), {
    retryAction: "retryNewStore",
    isEmpty: () => false,
    emptyReason: "no_match",
  })
  const s = <T,>(f: (d: NewStoreData) => T) =>
    guardSection(dataP.then((sd) => mapReady(sd, f)), "retryNewStore")
  return {
    form: s(formOf),
    switches: s(switchesOf),
    checklist: s(checklistOf),
  }
}

