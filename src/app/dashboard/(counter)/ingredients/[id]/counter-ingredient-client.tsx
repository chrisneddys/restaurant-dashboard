"use client"

import { useCallback, useMemo, useState, useTransition } from "react"
import { usePathname, useRouter } from "next/navigation"
import {
  Chart,
  DateControl,
  MenuPhoto,
  Note,
  PageHead,
  Section,
  Strip,
  Table,
  useCounterTransition,
  usePageChrome,
  type Column,
  type SwitchableStore,
} from "@/components/counter"
import { BigNumber, BigNumbers, PageTabs } from "@/components/counter/ui"
import { safely } from "@/lib/counter/safely"
import { ingredientPhoto } from "@/lib/counter/ingredient-photos"
import { readCounterParams, writeCounterParams } from "@/lib/counter/url-state"
import { liveParams } from "@/lib/counter/live-params"
import type { SectionSources } from "@/lib/counter/adapters/types"
import type { IngredientCost, IngredientSections } from "@/lib/counter/adapters/ingredient"
import { saveIngredientCost } from "@/lib/counter/actions/ingredient"
import { costFromTyped, priceAsTyped } from "@/lib/counter/ingredient-price-form"
import { unitCost } from "@/lib/counter/format"
import { useLeaveGuard } from "@/components/counter/keep/use-leave-guard"

/**
 * One ingredient, composed from `P.ingredient.desk()`
 * (`docs/counter/counter-prototype.html:7024`) in the prototype's own order:
 *
 *   strip -> price history -> a split of matched SKUs and used-in.
 *
 * Two sections are OURS and not the prototype's: "Deliveries", between the
 * price history and the split, and "What this costs" at the foot. Each is
 * argued where it is built — `deliveriesOf` and `costOf` in the adapter.
 * `e2e/fidelity/manifest.ts` carries the extra-landmark allowance for the
 * cost form; "Deliveries" adds one `.sec`, one `.sec__head` and one `.tbl`
 * on top of that and has no allowance yet, so `npm run fidelity` reports
 * three unexplained extras on this route until one is measured and written.
 *
 * The adapter's docblock argues the departures. Two of the five strip cells
 * and one table column describe data this account does not have — there is no
 * on-hand figure for anything, and `IngredientSkuMatch` has no confidence
 * column — and the prototype's whole narrative is an ingredient getting more
 * expensive, where this one got cheaper.
 */
type CounterIngredientSections = SectionSources<IngredientSections>

/**
 * CORRECTING THE PRICE — the one figure on this page the owner can be right
 * about and we can be wrong.
 *
 * `P.ingredient` has no button on it: the prototype's ingredient sheet is
 * "price history, the SKUs that match it, and everything it touches", a
 * reading surface end to end. This section is a deliberate addition to it, and
 * `e2e/fidelity/manifest.ts` carries the allowance that says so.
 *
 * The reason is in `costOf`, and it is the most expensive bug this codebase
 * has: `costPerRecipeUnit` is derived from vendor pack metadata, the parse
 * fails often enough to have its own guard, and when it fails it multiplies
 * $/unit by ten to two hundred. That number is what every recipe on the
 * account multiplies, so it lands in COGS and in the P&L — one week of this
 * account once read $193k because of it. `selectNonSpikeCostIndex` keeps the
 * spike out of the figures; nothing has ever fixed the stored value, and the
 * editorial ingredient sheet's form for doing it was dropped in the rebuild.
 * The person who knows what a case actually costs had no way to say so.
 *
 * It asks for the price of what the page shows (one bottle, one sleeve) and
 * stores it per recipe unit. The recipe unit sits behind its own button: half
 * of all bad costs are a good number against the wrong unit, so it has to be
 * fixable here, but changing it alone re-prices every recipe. While it is
 * being changed the price box asks for the price of one NEW unit.
 *
 * The lock is here rather than in an admin screen because the owner who has
 * just typed the right number is exactly the person who needs to stop the next
 * sync from putting the wrong one back.
 */
function CostForm({ cost }: { cost: IngredientCost }) {
  const router = useRouter()
  const [saving, startSaving] = useTransition()
  // What was typed, or null while the stored price stands.
  const [typed, setTyped] = useState<string | null>(null)
  const [unit, setUnit] = useState(cost.recipeUnit ?? "")
  const [unitOpen, setUnitOpen] = useState(cost.recipeUnit === null)
  const [locked, setLocked] = useState(cost.costLocked)
  const newUnit = unit.trim() !== (cost.recipeUnit ?? "")
  const per = newUnit ? 1 : (cost.priced?.per ?? 1)
  const one = newUnit ? unit.trim() || "unit" : (cost.priced?.one ?? "unit")
  const shownPrice = typed ?? priceAsTyped(cost.costNow, per)
  // Not edited: the stored price goes back exactly, not as it was shown.
  const next = typed === null || typed === priceAsTyped(cost.costNow, per) ? cost.costNow : costFromTyped(typed, per)
  // Ask before leaving with a typed price or unit not saved.
  useLeaveGuard(next !== cost.costNow || newUnit)
  const [error, setError] = useState<string | null>(null)

  const save = (nextLocked: boolean) => {
    setError(null)
    if (next !== null && Number.isNaN(next)) {
      setError("That is not a price.")
      return
    }
    startSaving(async () => {
      const result = await safely(() => saveIngredientCost({
        ingredientId: cost.ingredientId,
        costPerRecipeUnit: next,
        recipeUnit: unit.trim() === "" ? null : unit.trim(),
        costLocked: nextLocked,
      }))
      if (!result.ok) {
        setError("refused" in result && result.refused ? result.error : "That didn't save. Try again.")
        return
      }
      setLocked(nextLocked)
      setTyped(null)
      // Every recipe using this ingredient re-costs off the value just
      // written, and the strip at the top of this page prints it.
      router.refresh()
    })
  }

  return (
    <div className="sec__body in-cost">
      <label style={{ display: "grid", gap: 6 }}>
        <span className="ck-meta">{`What does one ${one} cost?`}</span>
        <span className="search" style={{ display: "block" }}>
          <input type="text" inputMode="decimal" value={shownPrice} placeholder="0.00" onChange={(e) => setTyped(e.target.value)} />
        </span>
      </label>
      {unitOpen ? (
        <label style={{ display: "grid", gap: 6, marginTop: 11 }}>
          <span className="ck-meta">Recipes measure it in (lb, oz, each). Changing this changes what every recipe with it costs.</span>
          <span className="search" style={{ display: "block" }}>
            <input type="text" value={unit} onChange={(e) => setUnit(e.target.value)} />
          </span>
        </label>
      ) : null}

      <div className="btnrow" style={{ marginTop: 11 }}>
        <button aria-busy={saving || undefined}
          className="btn btn--primary"
          type="button"
          disabled={saving}
          onClick={() => save(locked)}
        >
          Save this price
        </button>
        {/* Saves in the same call, so the owner never types a correction and
            then loses it to a sync because they forgot a second button. */}
        <button
          className="btn btn--quiet"
          type="button"
          disabled={saving}
          onClick={() => save(!locked)}
        >
          {locked ? "Unlock and let bills set it" : "Save and lock"}
        </button>
        {unitOpen ? null : (
          <button className="btn btn--quiet" type="button" onClick={() => setUnitOpen(true)}>
            Change how recipes measure it
          </button>
        )}
      </div>

      <Note>{error ?? cost.note}</Note>
    </div>
  )
}


/**
 * `Last bought` sits beside `Last price`, because the two are one fact read
 * together: a price is only a price while it is still being quoted, and this
 * column is what says whether it is. See `skusOf` in the adapter for why a
 * list of part numbers without a date is half a list.
 */
const SKU_COLUMNS: Column[] = [
  { key: "vendor", label: "Vendor" },
  { key: "product", label: "On the bill" },
  { key: "pack", label: "Case size" },
  { key: "conversion", label: "Counts as" },
  { key: "price", label: "Last price", numeric: true },
  { key: "seen", label: "Last bought" },
  { key: "lines", label: "Times bought", numeric: true },
]

const DELIVERY_COLUMNS: Column[] = [
  { key: "date", label: "Date" },
  { key: "vendor", label: "Vendor" },
  { key: "qty", label: "On the bill", numeric: true },
  { key: "recipeQty", label: "Came to", numeric: true },
  { key: "value", label: "Total", numeric: true },
]

const USED_COLUMNS: Column[] = [
  { key: "recipe", label: "Recipe" },
  { key: "qty", label: "Uses", numeric: true },
  { key: "cost", label: "Costs", numeric: true },
  { key: "sold", label: "Sold", numeric: true },
  { key: "move", label: "From the price change", numeric: true },
]

const ASK_SUGGESTIONS = [
  "How has this ingredient's price moved?",
  "When did this ingredient last arrive?",
  "Which recipes use this ingredient?",
  "Which vendors bill against it?",
]

export function CounterIngredientClient({
  params: paramsString,
  stores,
  today,
  title,
  invoiceName,
  sections,
}: {
  params: string
  stores: SwitchableStore[]
  today: Date
  title: string
  /** The bill's own words: the photo is found by them. */
  invoiceName: string
  sections: CounterIngredientSections
}) {
  const router = useRouter()
  const pathname = usePathname()
  const params = useMemo(() => new URLSearchParams(paramsString), [paramsString])
  const counterParams = useMemo(() => readCounterParams(params, today), [params, today])

  // The breadcrumb names the RECORD. The title is a prop rather than a read
  // off `sections.head`, because reading a section here would mean awaiting
  // the loader — see `getIngredientName`.
  usePageChrome({ leaf: title, askSuggestions: ASK_SUGGESTIONS })

  const { pending, startTransition } = useCounterTransition()

  const push = useCallback(
    (next: Parameters<typeof writeCounterParams>[1]) => {
      const qs = writeCounterParams(liveParams(params), next).toString()
      startTransition(() => {
        router.push(qs ? `${pathname}?${qs}` : pathname, { scroll: false })
      })
    },
    [params, pathname, router, startTransition],
  )

  const { range, presetId, comparisonId } = counterParams
  const storeName = stores.find((s) => s.id === counterParams.storeId)?.name ?? "All stores"

  return (
    <>
      <PageHead title={title} sub={storeName}>
        <DateControl
          presetId={presetId}
          comparisonId={comparisonId}
          range={range}
          onPreset={(id) => push({ presetId: id })}
          onComparison={(id) => push({ comparisonId: id })}
          onRange={(next) => push({ range: next })}
        />
      </PageHead>

      <IngredientPhoto name={invoiceName} alt={title} />

      <PageTabs
        label="Ingredient views"
        tabs={[
          {
            key: "prices",
            label: "Prices",
            content: (
              <>
                <Section bare title="The figures" data={sections.head} pending={pending}>
                  {(h) => (
                    <>
                      {/* Recipe unit and category. These belong under the title and
                          cannot go there: the masthead renders before the loader
                          resolves. */}
                      <BigNumbers>
                        <BigNumber
                          label={h.cells[0].label}
                          value={String(h.cells[0].value)}
                          vs={{ change: "", tone: "flat", against: String(h.cells[0].delta ?? "") }}
                        />
                      </BigNumbers>
                      <p className="ig-comes">{h.sub}</p>
                      <Strip cells={h.cells.slice(1)} />
                    </>
                  )}
                </Section>

                <Section
                  title="Price history"
                  meta={(p) => p.meta}
                  data={sections.prices}
                  pending={pending}
                  askAbout="how has this ingredient's price moved"
                >
                  {(p) => (
                    <>
                      <Chart {...p.chart} fmt={unitCost} />
                      <Note>
                        {p.note}
                      </Note>
                    </>
                  )}
                </Section>

                {/* The arrivals, under the prices. Both are read off the same invoice
                    lines, and "when did it last turn up, and how much" is the question
                    a reader asks straight after "what has it been costing". It sits
                    ABOVE the SKU split rather than below it because the reader who has
                    just seen a delivery is the one who then wants to know which code it
                    was billed under — and because the split is where this page stops
                    being one column. */}
                <Section
                  title="What it costs"
                  meta={(c) => c.meta}
                  data={sections.cost}
                  pending={pending}
                  pad={false}
                >
                  {(c) => <CostForm cost={c} />}
                </Section>
              </>
            ),
          },
          {
            key: "deliveries",
            label: "Deliveries",
            content: (
              <>
                <Section
                  title="Deliveries"
                  meta={(x) => x.meta}
                  data={sections.deliveries}
                  pending={pending}
                  pad={false}
                  askAbout="when did this ingredient last arrive"
                >
                  {(x) => (
                    <>
                      <Table columns={DELIVERY_COLUMNS} rows={x.rows} />
                      {/* No `.sec__body` on a table section, so the note carries the
                          body's own inset — same as the two tables below. */}
                      <Note flush>
                        {x.note}
                      </Note>
                    </>
                  )}
                </Section>
              </>
            ),
          },
          {
            key: "used",
            label: "Where used",
            content: (
              <>
                <div className="split">
                  <Section
                    title="How vendors bill it"
                    meta={(s) => s.meta}
                    data={sections.skus}
                    pending={pending}
                    pad={false}
                  >
                    {(s) => (
                      <>
                        <Table columns={SKU_COLUMNS} rows={s.rows} />
                        {/* No `.sec__body` — a table section emits the table alone, so
                            the note carries the body's own inset via `<Note flush>`. */}
                        <Note flush>
                          {s.note}
                        </Note>
                      </>
                    )}
                  </Section>

                  <Section
                    title="Used in"
                    meta={(u) => u.meta}
                    data={sections.usedIn}
                    pending={pending}
                    pad={false}
                    askAbout="which recipes use this ingredient"
                  >
                    {(u) => (
                      <>
                        <Table columns={USED_COLUMNS} rows={u.rows} />
                        <Note flush>
                          {u.note}
                        </Note>
                      </>
                    )}
                  </Section>
                </div>
              </>
            ),
          },
        ]}
      />

    </>
  )
}

/**
 * The ingredient's picture under its name, so the page opens on the thing
 * itself rather than its vendor SKU text. Nothing at all when there is no
 * shot: a dashed "No photo" box at the top of a page is noise, not news.
 */
function IngredientPhoto({ name, alt }: { name: string; alt: string }) {
  const frame = ingredientPhoto(name)
  if (!frame) return null
  return (
    <div className="mi-hero">
      <MenuPhoto frame={frame} alt={alt} size="full" />
      <p className="ck-meta" style={{ margin: 0 }}>
        Illustrative photo, not your vendor&apos;s exact product
      </p>
    </div>
  )
}
