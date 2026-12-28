"use client"

import { safely, sentence } from "@/lib/counter/safely"
import { PLATFORM_LABEL } from "@/lib/counter/channels"
import { stageWord } from "@/lib/counter/words"
import { STORE_COST } from "@/lib/counter/page-words"

import {
  Kv,
  MathLines,
  Note,
  PageHead,
  Section,
  useCounterTransition,
  usePageChrome,
  SubNav,
  useSurfaceHref,
} from "@/components/counter"
import { useEffect, useRef, useState, useTransition, type ReactNode } from "react"
import { useRouter } from "next/navigation"
import { ready } from "@/lib/counter/section-data"
import { money } from "@/lib/counter/format"
import {
  addFixedExpense,
  deactivateStore,
  saveTargetCogsPct,
  saveTargetLaborPct,
  editFixedExpense,
  removeFixedExpense,
  saveStoreFile,
} from "@/lib/counter/actions/store"
import { storesViewTabs } from "@/lib/counter/nav"
import { parseRatePercent } from "@/lib/counter/commission-rate-input"
import { setChecksPaused } from "@/lib/counter/actions/checks"
import type { SectionSources } from "@/lib/counter/adapters/types"
import type {
  StoreFileEditable,
  StoreExpenseLine,
  StoreFileSections,
} from "@/lib/counter/adapters/stores"
import { PageTabs } from "@/components/counter/ui"
import { CostBar, KeepBar, StoreFileTop, worstRate } from "./store-file-open"
import { useLeaveGuard } from "@/components/counter/keep/use-leave-guard"

/**
 * One store's file — `P.storecosts`.
 *
 * Every input is shown once, as a field, grouped the way an owner thinks
 * about them, one tab per group (Monthly costs, App fees, Targets, Store),
 * with one Save under the tabs that keeps all of them. A closed tab stays
 * mounted, so a half-typed number survives a look at another tab. The desk route and `/m/stores/[id]/edit` both render this.
 */

/** A number field that keeps a blank blank rather than turning it into zero. */
function fieldOf(v: number | null): string {
  // Linen is stored as a weekly charge converted to a month, so it arrives as
  // 238.33333333333334. A form field is for typing in, not for showing every
  // bit of a float.
  if (v === null) return ""
  return String(Math.round(v * 100) / 100)
}

function numberOf(raw: string): number | null {
  const trimmed = raw.trim()
  if (trimmed === "") return null
  const n = Number(trimmed)
  return Number.isFinite(n) ? n : null
}

/** A stored fraction as the percent the form edits; blank for "not known". */
const pctField = (v: number | null): string => (v === null ? "" : String(Math.round(v * 1000) / 10))

/** The payroll tax rate to the hundredth of a percent — 7.65, not 7.7. */
const pct2Field = (v: number | null): string => (v === null ? "" : String(Math.round(v * 10000) / 100))

/**
 * The five commission settings, in the order the Delivery commission table
 * lists them. Delivery rates are required columns (a blank is an error); the pickup and Grubhub rates may be cleared, which the P&L reads as
 * "not known" rather than free.
 */
const RATE_FIELDS = [
  { key: "doordash" as const, label: `${PLATFORM_LABEL.doordash} delivery`, required: true },
  { key: "doordashPickup" as const, label: `${PLATFORM_LABEL.doordash} pickup`, required: false },
  { key: "uber" as const, label: `${PLATFORM_LABEL.ubereats} delivery`, required: true },
  { key: "uberPickup" as const, label: `${PLATFORM_LABEL.ubereats} pickup`, required: false },
  { key: "grubhub" as const, label: PLATFORM_LABEL.grubhub, required: false },
]

const STAGES = [
  "pre_open" as const,
  "warming_up" as const,
  "ready" as const,
].map((value) => ({ value, label: stageWord(value) }))

const MONEY_FIELDS = [
  { key: "rent" as const, label: STORE_COST.rent, hint: "Every month" },
  { key: "labor" as const, label: STORE_COST.fixedPay, hint: "Every month, people on salary the schedule never sees" },
  { key: "cleaning" as const, label: STORE_COST.cleaning, hint: "Every month, the deep-clean service" },
  { key: "towels" as const, label: STORE_COST.linen, hint: "Every month, even if the bill comes weekly" },
]

/**
 * The store file's write path — the four fixed costs and the two commission
 * rates. The editorial build had these on a separate `/edit` route the
 * prototype never had; `P.storefile` is one page, and it is this one.
 *
 * THE COGS TARGET IS EDITABLE NOW, AND THIS COMMENT USED TO SAY IT COULD NOT
 * BE. It read: "shown and not editable: `updateStoreSchema` does not accept
 * `targetCogsPct`, so a field for it would save nothing." True about
 * `updateStore`, and wrong about the product — `setStoreTargetCogsPct` is its
 * own owner-gated action, has existed the whole time, and the editorial COGS
 * page called it. Saving therefore makes TWO writes behind one press, because
 * there are genuinely two actions; see `save`.
 *
 * It matters more than a field: the target is the line every food-cost chart
 * is drawn against, and of this account's three stores only Hollywood had one.
 * Glendale and Van Nuys were both null, so their charts had no plan to be over
 * or under and no screen could give them one.
 */
function StoreFileForm({
  data,
  picked,
  onPick,
  workings,
  location,
}: {
  data: StoreFileEditable
  picked: string | null
  onPick: (id: string | null) => void
  /** The two folds that explain the costs, drawn at the foot of their tab. */
  workings: ReactNode
  location: ReactNode
}) {
  const surface = useSurfaceHref()
  const router = useRouter()
  const formOf = (d: StoreFileEditable) => ({
    rent: fieldOf(d.rent),
    labor: fieldOf(d.labor),
    cleaning: fieldOf(d.cleaning),
    towels: fieldOf(d.towels),
    uber: pctField(d.uber),
    doordash: pctField(d.doordash),
    uberPickup: pctField(d.uberPickup),
    doordashPickup: pctField(d.doordashPickup),
    grubhub: pctField(d.grubhub),
    payrollTax: pct2Field(d.payrollTax),
    cashLimit: fieldOf(d.cashLimit),
    stage: d.stage,
  })
  const [form, setForm] = useState(() => formOf(data))
  // Its own field, because it has its own action. See `saveTargetCogsPct`.
  const [target, setTarget] = useState(
    data.cogsTarget === null ? "" : String(data.cogsTarget),
  )
  // The labor target, on the same footing: its own action, blank means none.
  const [laborTarget, setLaborTarget] = useState(
    data.laborTarget === null ? "" : String(data.laborTarget),
  )
  const [saving, startSaving] = useTransition()
  // The outcome travels with the text — see the same note in Settings.
  const [said, setSaid] = useState<{ ok: boolean; text: string } | null>(null)

  useEffect(() => {
    setForm(formOf(data))
  }, [
    data.rent, data.labor, data.cleaning, data.towels, data.uber, data.doordash,
    data.uberPickup, data.doordashPickup, data.grubhub, data.payrollTax, data.cashLimit, data.stage,
  ])

  useEffect(() => {
    setTarget(data.cogsTarget === null ? "" : String(data.cogsTarget))
    setLaborTarget(data.laborTarget === null ? "" : String(data.laborTarget))
  }, [data.cogsTarget, data.laborTarget])

  // Ask before leaving with store settings typed but not saved.
  useLeaveGuard(
    JSON.stringify(form) !== JSON.stringify(formOf(data)) ||
      target !== (data.cogsTarget === null ? "" : String(data.cogsTarget)) ||
      laborTarget !== (data.laborTarget === null ? "" : String(data.laborTarget)),
  )

  function save() {
    setSaid(null)
    // Every rate checked before anything is sent: a typo is an error on the
    // page, never a silently cleared or rescaled rate.
    const rates = {} as Record<(typeof RATE_FIELDS)[number]["key"], number | null>
    for (const f of RATE_FIELDS) {
      const r = parseRatePercent(form[f.key], f.label, { required: f.required })
      if (!r.ok) {
        setSaid({ ok: false, text: sentence(r.error) })
        return
      }
      rates[f.key] = r.value
    }
    const tax = parseRatePercent(form.payrollTax, "Employer payroll tax", { required: false })
    if (!tax.ok) {
      setSaid({ ok: false, text: sentence(tax.error) })
      return
    }
    const cashLimit = numberOf(form.cashLimit)
    if (cashLimit === null || cashLimit < 0 || cashLimit > 1000) {
      setSaid({ ok: false, text: "Cash short or over needs a number from 0 to 1000." })
      return
    }
    startSaving(async () => {
      const result = await safely(() => saveStoreFile(data.storeId, {
        name: data.name,
        address: null,
        phone: null,
        fixedMonthlyRent: numberOf(form.rent),
        fixedMonthlyLabor: numberOf(form.labor),
        fixedMonthlyTowels: numberOf(form.towels),
        fixedMonthlyCleaning: numberOf(form.cleaning),
        // Required fields: `parseRatePercent` has already refused a blank.
        uberCommissionRate: rates.uber ?? data.uber * 100,
        doordashCommissionRate: rates.doordash ?? data.doordash * 100,
        uberPickupCommissionRate: rates.uberPickup,
        doordashPickupCommissionRate: rates.doordashPickup,
        grubhubCommissionRate: rates.grubhub,
        employerPayrollTaxRate: tax.value,
        cashShortLimit: cashLimit,
        ...(form.stage !== data.stage ? { lifecycleStage: form.stage } : {}),
      }))
      if (!result.ok) {
        setSaid({ ok: false, text: `Could not save: ${sentence(result.error)}` })
        return
      }
      /*
       * The target is a SECOND write, because it is a second action —
       * `updateStore` genuinely does not accept `targetCogsPct` and
       * `setStoreTargetCogsPct` genuinely does. One press, so the reader never
       * has to know there are two; a blank box clears the target rather than
       * setting it to zero, which are different things to draw a chart
       * against.
       */
      const trimmed = target.trim()
      const wanted = trimmed === "" ? null : Number(trimmed)
      if (wanted !== null && (!Number.isFinite(wanted) || wanted < 0 || wanted > 100)) {
        setSaid({ ok: false, text: "The food-cost target must be a percent between 0 and 100." })
        return
      }
      if (wanted !== data.cogsTarget) {
        const t = await safely(() => saveTargetCogsPct(data.storeId, wanted))
        if (!t.ok) {
          setSaid({ ok: false, text: `Inputs saved, but the target did not: ${sentence(t.error)}` })
          return
        }
      }
      // The labor target, the same way: a third write on the one press.
      const laborTrimmed = laborTarget.trim()
      const laborWanted = laborTrimmed === "" ? null : Number(laborTrimmed)
      if (laborWanted !== null && (!Number.isFinite(laborWanted) || laborWanted <= 0 || laborWanted > 100)) {
        setSaid({ ok: false, text: "Inputs saved, but the labor target must be a percent above 0 and at most 100." })
        return
      }
      if (laborWanted !== data.laborTarget) {
        const t = await safely(() => saveTargetLaborPct(data.storeId, laborWanted))
        if (!t.ok) {
          setSaid({ ok: false, text: `Inputs saved, but the labor target did not: ${sentence(t.error)}` })
          return
        }
      }
      setSaid({ ok: true, text: "Saved." })
      // No router.refresh(): saveStoreFile revalidates the desk and phone store pages.
    })
  }

  /*
   * Deactivating navigates AWAY rather than refreshing. The store-file loader
   * reads `where: { isActive: true }`, so the moment this succeeds there is no
   * file at this route to re-render — staying here would show the reader an
   * error for a thing that worked.
   */
  const deactivate = () => {
    setSaid(null)
    startSaving(async () => {
      const result = await safely(() => deactivateStore(data.storeId))
      if (!result.ok) {
        setSaid({ ok: false, text: result.error })
        return
      }
      router.push(surface("/dashboard/stores"))
    })
  }

  /*
   * EACH INPUT ONCE, FOUR TABS (open look, 2026-12-21).
   *
   * The fields are the page: no read-only copies beside them. Sixteen inputs
   * in one scroll became four short tabs. Each tab is its own `Section` over
   * the one `editable` value, so it gets the Counter section frame without a
   * second load. Fixed-expense lines sit in Monthly costs, beside rent,
   * because that is where an owner looks for a recurring bill.
   */
  const loaded = ready(data)
  const rateInput = (key: (typeof RATE_FIELDS)[number]["key"], label: string, required: boolean) => (
    <input
      className="inp storefile__num"
      type="number"
      min="0"
      max="100"
      step="0.1"
      inputMode="decimal"
      aria-label={`${label} fee percent`}
      placeholder={required ? undefined : "Not known"}
      value={form[key]}
      onChange={(e) => setForm((p) => ({ ...p, [key]: e.target.value }))}
    />
  )

  return (
    <>
      <PageTabs
        label="Store file"
        tabs={[
          {
            key: "costs",
            label: "Monthly costs",
            content: (
              <div className="st-tab">
                <Section title="Monthly costs" meta="spread over the days of the month" data={loaded}>
                  {() => (
                    <>
                      <CostBar
                        parts={[
                          ...MONEY_FIELDS.map((f) => ({ key: f.key, label: f.label, value: numberOf(form[f.key]) })),
                          {
                            key: "other",
                            label: "Other costs",
                            value: data.expenseLines.reduce((t, l) => t + l.monthly, 0),
                          },
                        ]}
                      />
                      {MONEY_FIELDS.map((f) => (
                        <div className="setrow" key={f.key}>
                          <div className="tx">
                            <b>{f.label}</b>
                            <span>{f.hint}</span>
                          </div>
                          <input
                            className="inp storefile__num"
                            type="number"
                            min="0"
                            step="1"
                            inputMode="decimal"
                            aria-label={f.label}
                            placeholder="Not set"
                            value={form[f.key]}
                            onChange={(e) => setForm((p) => ({ ...p, [f.key]: e.target.value }))}
                          />
                        </div>
                      ))}
                      <ExpenseEditor
                        storeId={data.storeId}
                        lines={data.expenseLines}
                        picked={picked}
                        onPick={onPick}
                      />
                    </>
                  )}
                </Section>
                {workings}
              </div>
            ),
          },
          {
            key: "fees",
            label: "App fees",
            content: (
            <Section title="App fees" meta="percent of the price after discounts" data={loaded}>
              {() => (
                <>
                  <p className="st-say">{worstRate(RATE_FIELDS.map((f) => ({ label: f.label, pct: numberOf(form[f.key]) })))}</p>
                  {RATE_FIELDS.map((f) => (
                    <div className="setrow st-fee" key={f.key}>
                      <div className="tx">
                        <b>{f.label}</b>
                        <span>{data.observed[f.key]}</span>
                      </div>
                      <KeepBar pct={numberOf(form[f.key])} />
                      {rateInput(f.key, f.label, f.required)}
                    </div>
                  ))}
                </>
              )}
            </Section>
            ),
          },
          {
            key: "targets",
            label: "Targets",
            content: (
            <Section title="Targets" data={loaded}>
              {() => (
                <>
                  {/* Employer payroll tax: loaded onto Harri wages in every labor figure. */}
                  <div className="setrow">
                    <div className="tx">
                      <b>Employer payroll tax</b>
                      <span>Added to Harri wages. 7.65% is the federal share; add your California rates. Blank adds none.</span>
                    </div>
                    <input
                      className="inp storefile__num"
                      type="number"
                      min="0"
                      max="100"
                      step="0.01"
                      inputMode="decimal"
                      aria-label="Employer payroll tax percent"
                      placeholder="None"
                      value={form.payrollTax}
                      onChange={(e) => setForm((p) => ({ ...p, payrollTax: e.target.value }))}
                    />
                  </div>
                  <div className="setrow">
                    <div className="tx">
                      <b>Cash short or over</b>
                      <span>Dollars a drawer&apos;s count can be off before the Cash tab marks it.</span>
                    </div>
                    <input
                      className="inp storefile__num"
                      type="number"
                      min="0"
                      max="1000"
                      step="1"
                      inputMode="decimal"
                      aria-label="Cash short or over, dollars"
                      value={form.cashLimit}
                      onChange={(e) => setForm((p) => ({ ...p, cashLimit: e.target.value }))}
                    />
                  </div>
                  {/* `.setrow`, not `.editrow` — see the history of this row in git:
                      borrowed `.editrow` once rendered its label and hint on one
                      italic line over an unboxed number. */}
                  <div className="setrow">
                    <div className="tx">
                      <b>Food cost target</b>
                      <span>The plan line on food-cost charts. Blank means no plan, not zero.</span>
                    </div>
                    <input
                      className="inp storefile__num"
                      type="number"
                      min="0"
                      max="100"
                      step="0.1"
                      inputMode="decimal"
                      aria-label="Food cost target percent"
                      placeholder="No plan"
                      value={target}
                      onChange={(e) => setTarget(e.target.value)}
                    />
                  </div>
                  <div className="setrow">
                    <div className="tx">
                      <b>Labor target</b>
                      <span>Labor as a percent of sales. The Labor page grades each day and store against it. Blank means no target, not zero.</span>
                    </div>
                    <input
                      className="inp storefile__num"
                      type="number"
                      min="0"
                      max="100"
                      step="0.1"
                      inputMode="decimal"
                      aria-label="Labor target percent"
                      placeholder="No target"
                      value={laborTarget}
                      onChange={(e) => setLaborTarget(e.target.value)}
                    />
                  </div>
                </>
              )}
            </Section>
            ),
          },
          {
            key: "store",
            label: "Store",
            content: (
              <div className="st-tab">
            <Section title="Store" data={loaded}>
              {() => (
                <>
                  {/* Lifecycle: what the nightly model and every "trading" badge read. */}
                  <div className="setrow">
                    <div className="tx">
                      <b>Stage</b>
                      <span>A store that is not open yet gets no forecast.</span>
                    </div>
                    <select
                      className="fld"
                      value={form.stage}
                      aria-label="Stage"
                      onChange={(e) =>
                        setForm((p) => ({ ...p, stage: e.target.value as StoreFileEditable["stage"] }))
                      }
                    >
                      {STAGES.map((st) => (
                        <option key={st.value} value={st.value}>
                          {st.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  <ChecksPauseRow storeId={data.storeId} since={data.checksPausedSince} />

                  {/* `P.storecosts` draws "Deactivate this store" and "Delete" side
                      by side. In this codebase those are ONE operation:
                      `deleteStore` sets `isActive: false` and touches nothing else.
                      So one button, named for what actually happens. See
                      `deactivateStore`. It is a row here, away from Save, so the
                      two are never pressed for each other. */}
                  <div className="setrow">
                    <div className="tx">
                      <b>Deactivate this store</b>
                      <span>Hides it from every page. Its history stays.</span>
                    </div>
                    <button className="btn" type="button" disabled={saving} onClick={deactivate}>
                      Deactivate
                    </button>
                  </div>
                </>
              )}
            </Section>
                {location}
              </div>
            ),
          },
        ]}
      />

      <div className="btnrow storefile__save">
        <button aria-busy={saving || undefined} className="btn btn--primary" type="button" disabled={saving} onClick={save}>
          Save changes
        </button>
      </div>

      <Note live={said !== null} tone={said === null ? undefined : said.ok ? "good" : "bad"}>
        {said?.text ??
          "Saves every tab at once. Type 25 for 25%."}
      </Note>
    </>
  )
}

/**
 * Store checks on or paused, for training crew. Its own button rather than a
 * field under "Save the inputs": pausing is an immediate switch the owner
 * flips at the store, and resuming clears the practice ticks, so it should
 * never ride along with an unrelated save.
 */
function ChecksPauseRow({ storeId, since }: { storeId: string; since: string | null }) {
  const [busy, start] = useTransition()
  const [error, setError] = useState<string | null>(null)
  const paused = since !== null
  const flip = () => {
    setError(null)
    start(async () => {
      const r = await safely(() => setChecksPaused({ storeId, paused: !paused }))
      // No router.refresh(): the action revalidates /stores, and Next sends the
      // re-rendered page back with the action's own response.
      if (!r.ok) setError(r.error)
    })
  }
  return (
    <div className="setrow">
      <div className="tx">
        <b>Store checks{paused ? " \u00b7 paused" : ""}</b>
        <span>
          {error ??
            (paused
              ? `Paused since ${since} for training. Nothing counts as missed or late, and the crew page is practice only. Resuming clears the practice ticks.`
              : "Pause while you teach crew the checks. Nothing counts as missed or late until you resume.")}
        </span>
      </div>
      <button
        className={paused ? "btn btn--primary" : "btn"}
        type="button"
        disabled={busy}
        aria-pressed={paused}
        onClick={flip}
      >
        {busy ? (paused ? "Resuming\u2026" : "Pausing\u2026") : paused ? "Resume checks" : "Pause checks"}
      </button>
    </div>
  )
}

/**
 * ADDING, EDITING AND REMOVING A FIXED EXPENSE.
 *
 * `P.storecosts` draws this as a `.setrow` in "Edit this file": "Add a fixed
 * expense — name, amount and cadence, weekly, monthly or annual. It becomes
 * its own P&L row", with an "Add a line" button beside it.
 *
 * `e2e/fidelity/manifest.ts` declared that button absent because "nothing
 * writes `StoreFixedExpense`, `prisma.storeFixedExpense.create` appears
 * nowhere outside the generated client". That was not true — it is checked
 * again in the commit that adds this — and the allowance is corrected there.
 * `src/app/actions/store/fixed-expense-actions.ts` has owner-gated create,
 * update and delete, and the editorial store dossier called all three.
 *
 * **Each line becomes its own P&L row**, which is why the gap mattered more
 * than its size: a rent nobody can enter is a P&L understated by the rent,
 * every month, with nothing on screen to notice.
 *
 * ## ONE FORM, TWO JOBS
 *
 * Selecting a row in the table above loads it here and the primary becomes
 * "Save this line"; with nothing selected it adds. That is one control set
 * rather than a button per row — the table has as many rows as the owner has
 * expenses, and a per-row pair is a landmark count that changes every time
 * they add one, which is a count no fidelity allowance can name. The alert
 * inbox reached the same shape from the same direction.
 *
 * "Remove this line" is a real delete rather than a deactivation, because
 * `deleteStoreFixedExpense` is one, and it is disabled with nothing selected
 * rather than hidden: the prototype ships a disabled `.btn` on the invoice
 * page for the same reason, and a control that vanishes is one the reader has
 * to rediscover.
 */
function ExpenseEditor({
  storeId,
  lines,
  picked,
  onPick,
}: {
  storeId: string
  lines: StoreExpenseLine[]
  picked: string | null
  onPick: (id: string | null) => void
}) {
  const [saving, startSaving] = useTransition()
  const selected = picked
  const setSelected = onPick
  const [label, setLabel] = useState("")
  const [amount, setAmount] = useState("")
  const [frequency, setFrequency] = useState<"WEEKLY" | "MONTHLY" | "YEARLY">("MONTHLY")
  const [said, setSaid] = useState<string | null>(null)

  /*
   * The selection lives in the PARENT, because the table that sets it is
   * rendered by the parent from a different section. This mirrors the picked
   * line's own values down into the three fields whenever it changes, and
   * clears them when it is dropped — so pressing a row in the table above
   * fills the form, and saving (which clears the selection) empties it back to
   * the add case.
   */
  const lastPicked = useRef<string | null>(null)
  useEffect(() => {
    if (lastPicked.current === picked) return
    lastPicked.current = picked
    const line = picked === null ? null : lines.find((l) => l.id === picked)
    setLabel(line?.label ?? "")
    setAmount(line === null || line === undefined ? "" : String(line.amount))
    setFrequency(line?.frequency ?? "MONTHLY")
    setSaid(null)
  }, [picked, lines])

  const clear = () => {
    setSelected(null)
    setLabel("")
    setAmount("")
    setFrequency("MONTHLY")
  }

  const submit = () => {
    const value = Number(amount.trim())
    /*
     * THREE FAILURES, THREE SENTENCES.
     *
     * All three used to answer "A line needs a name and an amount." — which is
     * true of the first two and false of the third: a line entered as
     * "Insurance / -50" HAS a name and HAS an amount, and the reader was told
     * to supply what they had just supplied. The one thing wrong with it, the
     * minus sign, was the one thing not mentioned.
     */
    if (label.trim() === "") {
      setSaid("A line needs a name.")
      return
    }
    if (amount.trim() === "" || !Number.isFinite(value)) {
      setSaid("A line needs an amount, as a number.")
      return
    }
    if (value < 0) {
      setSaid("An amount cannot be below zero.")
      return
    }
    setSaid(null)
    startSaving(async () => {
      const result = selected
        ? await editFixedExpense({ id: selected, label: label.trim(), amount: value, frequency })
        : await addFixedExpense({
            storeId,
            label: label.trim(),
            amount: value,
            frequency,
          })
      if (!result.ok) {
        setSaid(result.error)
        return
      }
      clear()
      // No router.refresh(): the action revalidates both store files and every
      // P&L that reads fixed cost, so the table and the total move together.
    })
  }

  const remove = () => {
    if (!selected) return
    setSaid(null)
    startSaving(async () => {
      const result = await safely(() => removeFixedExpense(selected))
      if (!result.ok) {
        setSaid(result.error)
        return
      }
      clear()
      // No router.refresh(): removeFixedExpense revalidates the store pages.
    })
  }

  /* A FRAGMENT, NOT A `.sec__body`. `P.storecosts` wraps the whole of "Edit
     this file" in ONE `.sec__body` — setrows, the button row and the callout
     together — and this editor renders inside the form that already sits in
     it. A second one is an extra landmark and, worse, a second inset around
     content that is already inset. The gate caught it. */
  /* A FRAGMENT, NOT A `.sec__body`: this renders inside the Monthly costs
     section, which already has one. A second is a second inset. */
  return (
    <>
      {lines.map((l) => (
        <button
          type="button"
          key={l.id}
          className={l.id === selected ? "setrow setrow--pick is-on" : "setrow setrow--pick"}
          aria-pressed={l.id === selected}
          onClick={() => setSelected(l.id === selected ? null : l.id)}
        >
          <span className="tx">
            <b>{l.label}</b>
            <span>
              {l.frequency === "MONTHLY"
                ? "Monthly"
                : `${l.frequency === "WEEKLY" ? "Weekly" : "Yearly"} ${money(l.amount)}`}
              {" · tap to change"}
            </span>
          </span>
          <span className="setrow__val">{money(l.monthly)}/mo</span>
        </button>
      ))}

      <div className="setrow setrow--stack">
        <div className="tx">
          <b>{selected ? "Change this cost" : "Add another monthly cost"}</b>
          <span>
            {selected
              ? "Change it and save, or remove it. Past P&Ls change with it."
              : "Insurance, software, a loan payment. Each one becomes its own P&L line."}
          </span>
        </div>
        <div className="storefile__exp">
          <input
            className="fld"
            type="text"
            value={label}
            placeholder="Name"
            aria-label="Expense name"
            onChange={(e) => setLabel(e.target.value)}
          />
          <input
            className="fld"
            type="text"
            inputMode="decimal"
            value={amount}
            placeholder="Amount"
            aria-label="Expense amount"
            onChange={(e) => setAmount(e.target.value)}
          />
          <select
            className="fld"
            value={frequency}
            aria-label="How often"
            onChange={(e) =>
              setFrequency(e.target.value as "WEEKLY" | "MONTHLY" | "YEARLY")
            }
          >
            <option value="WEEKLY">Weekly</option>
            <option value="MONTHLY">Monthly</option>
            <option value="YEARLY">Yearly</option>
          </select>
        </div>
        <div className="btnrow">
          <button aria-busy={saving || undefined} className="btn" type="button" disabled={saving} onClick={submit}>
            {selected ? "Save this cost" : "Add it"}
          </button>
          {selected ? (
            <button className="btn" type="button" disabled={saving} onClick={remove}>
              Remove it
            </button>
          ) : null}
        </div>
      </div>

      {said ? <Note tone="bad">{said}</Note> : null}
    </>
  )
}

/**
 * One store's file: what it costs a month, then four tabs of inputs with one
 * Save, and the working folded at the foot of the tab it explains.
 *
 * **No date control.** The prototype had one because the math panel prorates
 * fixed cost to a range. That panel is now a fold an owner opens on purpose,
 * and a date picker on a settings page read as "these settings change by
 * date", which they do not. The math still uses the URL's range (the default
 * when there is none) and says how many days it covers.
 *
 * **No "Needs you" queue.** A store file states what is missing in the fields
 * themselves — a blank rent reads as a blank rent.
 */
export function CounterStoreFileClient({
  title,
  storeId,
  sections,
}: {
  title: string
  /* The ROUTE's id, not `data.storeId`: the bar is drawn before the sections
     resolve, and a tab that appears a beat late is a tab that moves under the
     pointer. */
  storeId: string
  params: string
  today: Date
  sections: SectionSources<StoreFileSections>
}) {
  const surface = useSurfaceHref()

  usePageChrome({
    storeId,
    storeName: title,
    leaf: title,
    askSuggestions: [
      "What is missing from this store's file?",
      "What app fees does this store use?",
      "How much of its monthly costs falls in these days?",
    ],
  })

  const { pending } = useCounterTransition()

  // Which fixed-expense line the editor is holding. Component state rather
  // than the URL: a half-finished edit is not a thing worth linking to.
  const [pickedExpense, setPickedExpense] = useState<string | null>(null)

  return (
    <>
      <PageHead
        title={title}
        sub="The costs and rates only you can tell us. Every number here feeds the P&L."
      />

      {/* `VIEWS.stores` — see `storesViewTabs` in `nav.ts`. */}
      <SubNav items={storesViewTabs("/dashboard/stores", storeId).map((t) => ({ ...t, href: surface(t.href) }))} label="Stores" />

      <Section bare title="The figures" data={sections.head} pending={pending}>
        {(h) => <StoreFileTop data={h} />}
      </Section>

      {/* `keep`: pausing checks, adding a cost, a new date or the save itself all
          bring a new promise, and none of them may throw away what is typed. */}
      <Section keep bare title="Your inputs" data={sections.editable} pending={pending}>
        {(e) => (
          <StoreFileForm
            data={e}
            picked={pickedExpense}
            onPick={setPickedExpense}
            workings={
              <>
                <Section
                  title="How this is worked out"
                  meta={(m) => m.meta}
                  data={sections.math}
                  pending={pending}
                  fold="closed"
                >
                  {(m) => (
                    <>
                      <MathLines rows={m.rows} />
                      <Note>{m.note}</Note>
                    </>
                  )}
                </Section>
                <Section
                  title="Where each number goes"
                  meta="on the P&L"
                  data={sections.lands}
                  pending={pending}
                  fold="closed"
                >
                  {(rows) => <Kv rows={rows} />}
                </Section>
              </>
            }
            location={
              <Section
                title="Location"
                meta={(i) => i.placeMeta}
                data={sections.inputs}
                pending={pending}
                fold="closed"
              >
                {(i) => <Kv rows={i.place} />}
              </Section>
            }
          />
        )}
      </Section>
    </>
  )
}
