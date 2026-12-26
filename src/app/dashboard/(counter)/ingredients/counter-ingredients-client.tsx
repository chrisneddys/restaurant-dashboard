"use client"

import { useCallback, useMemo } from "react"
import { usePathname, useRouter } from "next/navigation"
import {
  DateControl,
  MenuPhoto,
  Note,
  PageHead,
  Queue,
  Section,
  Table,
  useCounterTransition,
  usePageChrome,
  type Column,
  type SwitchableStore,
  SubNav,
} from "@/components/counter"
import { Fold, PageTabs } from "@/components/counter/ui"
import { INGREDIENT_TABS } from "@/lib/counter/nav"
import { ingredientPhoto } from "@/lib/counter/ingredient-photos"
import { readCounterParams, writeCounterParams } from "@/lib/counter/url-state"
import { liveParams } from "@/lib/counter/live-params"
import { rangeLabel } from "@/lib/counter/date-range"
import type { SectionSources } from "@/lib/counter/adapters/types"
import type { IngredientsSections } from "@/lib/counter/adapters/ingredients"
import { InboxRow } from "./inbox-row"
import { IngredientsFixList, IngredientsPlainHead, IngredientsSummaryTab } from "./ingredients-plain-ui"
import { IngredientsPricesTab } from "./ingredients-prices-tab"
import { IngredientsPantryTab, IngredientsSpendTab } from "./ingredients-pantry-spend"

/**
 * Ingredients made plain (owner's go 2026-11-28; mock
 * https://claude.ai/artifact/XKRkNUFwGHJEDV3bZm8REB). The head answers "what
 * are my ingredients costing me, and what changed?"; five tabs follow, the
 * same on the phone (`/m/ingredients`):
 *
 *   Summary  biggest price moves (photo cards), supplies each week, where the money went, Needs you
 *   Prices   one ingredient's 12-week line, then Going up / Coming down
 *   Pantry   photo cards with what each costs; the full catalogue table in one fold
 *   Spend    invoice-to-plate map, by store, by vendor
 *   Fix      what needs doing, the review inbox, food in no recipe, modifiers
 *
 * The date control still governs what it always did (the catalogue's spend
 * and order, food in no recipe, modifiers). The plain blocks keep their own
 * windows and say so; see `@/lib/counter/ingredients-plain`.
 */
type CounterIngredientsSections = SectionSources<IngredientsSections>

/**
 * The catalogue's five, and the one header on this page that still says
 * thirty days on purpose.
 *
 * `move` is `@/lib/counter/price-move`'s figure — the latest normalised price
 * against its own trailing 120-day median, the same one every page that
 * prints a price move reads. It does not follow the date control: a one-day
 * range, the default on every Counter page, has no history to compare
 * against. So the header says "Price move", not a window the control sets.
 */
const CATALOGUE_COLUMNS: Column[] = [
  { key: "item", label: "Ingredient" },
  { key: "vendors", label: "Vendors", numeric: true },
  { key: "price", label: "Last price", numeric: true },
  { key: "move", label: "Price move", numeric: true },
  { key: "recipes", label: "Recipes", numeric: true },
]

const MODIFIER_COLUMNS: Column[] = [
  { key: "modifier", label: "Add-on" },
  { key: "sold", label: "Sold", numeric: true },
  { key: "price", label: "Price", numeric: true },
  { key: "maps", label: "Uses" },
  { key: "state", label: "Cost" },
]

const ASK_SUGGESTIONS = [
  "Which ingredient prices moved most against their usual price?",
  "How much do I buy that is in no recipe?",
  "Which invoice lines still match nothing?",
]

export function CounterIngredientsClient({
  params: paramsString,
  stores,
  today,
  sections,
}: {
  params: string
  stores: SwitchableStore[]
  today: Date
  sections: CounterIngredientsSections
}) {
  const router = useRouter()
  const pathname = usePathname()
  const params = useMemo(() => new URLSearchParams(paramsString), [paramsString])
  const counterParams = useMemo(() => readCounterParams(params, today), [params, today])

  usePageChrome({ askSuggestions: ASK_SUGGESTIONS })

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
  const windowLabel = rangeLabel(range, "custom")

  return (
    <>
      <PageHead title="Ingredients" sub={`${storeName} · what they cost and what changed`}>
        <DateControl
          presetId={presetId}
          comparisonId={comparisonId}
          range={range}
          onPreset={(id) => push({ presetId: id })}
          onComparison={(id) => push({ comparisonId: id })}
          onRange={(next) => push({ range: next })}
        />
      </PageHead>

      <SubNav items={INGREDIENT_TABS} label="Ingredients" />

      <Section bare title="Ingredients in a sentence" data={sections.plain} pending={pending}>
        {(p) => <IngredientsPlainHead p={p} />}
      </Section>

      <PageTabs
        label="Ingredient views"
        tabs={[
          {
            key: "summary",
            label: "Summary",
            content: (
              <Section bare title="Summary" data={sections.plain} pending={pending}>
                {(p) => <IngredientsSummaryTab p={p} />}
              </Section>
            ),
          },
          {
            key: "prices",
            label: "Prices",
            content: (
              <Section bare title="Prices" data={sections.plain} pending={pending}>
                {(p) => <IngredientsPricesTab p={p} />}
              </Section>
            ),
          },
          {
            key: "pantry",
            label: "Pantry",
            content: (
              <>
                <Section bare title="Pantry" data={sections.plain} pending={pending}>
                  {(p) => <IngredientsPantryTab p={p} />}
                </Section>
                <Fold summary="Every ingredient with its last price">
                  <Section
                    title="Every ingredient"
                    meta={(c) => `${c.meta} · spend ${windowLabel}`}
                    data={sections.catalogue}
                    pending={pending}
                    pad={false}
                  >
                    {(c) => <Table columns={CATALOGUE_COLUMNS} rows={c.rows.map(withPhoto)} />}
                  </Section>
                </Fold>
              </>
            ),
          },
          {
            key: "spend",
            label: "Spend",
            content: (
              <Section bare title="Spend" data={sections.plain} pending={pending}>
                {(p) => <IngredientsSpendTab p={p} />}
              </Section>
            ),
          },
          {
            key: "fix",
            label: "Fix",
            content: (
              <>
                <Section bare title="To fix" data={sections.plain} pending={pending}>
                  {(p) => <IngredientsFixList p={p} />}
                </Section>
                <Section title="Match invoice lines" meta={(i) => i.meta} data={sections.inbox} pending={pending}>
                  {(i) => (
                    <>
                      {i.clusters.map((c) => (
                        <InboxRow key={c.key} cluster={c} candidates={i.candidates} />
                      ))}
                      <Note>{i.note}</Note>
                    </>
                  )}
                </Section>
                <Section
                  title="Bought, and in no recipe"
                  meta={(w) => w.meta}
                  data={sections.work}
                  pending={pending}
                  askAbout="how much do I buy that is in no recipe"
                >
                  {(w) => <Queue items={w.items} />}
                </Section>
                <Section
                  title="Add-ons and what they use"
                  meta={(m) => m.meta}
                  data={sections.modifiers}
                  pending={pending}
                  pad={false}
                >
                  {(m) => <Table columns={MODIFIER_COLUMNS} rows={m.rows} />}
                </Section>
              </>
            ),
          },
        ]}
      />
    </>
  )
}

/**
 * The catalogue row with the ingredient's picture beside its name. Added here
 * rather than in the adapter: the loader's rows cross the server boundary as
 * data. The photo map is keyed on the bill's own name.
 */
function withPhoto<R extends { cells: Record<string, unknown> }>(row: R): R {
  const { item: name, invoiceName } = row.cells
  if (typeof name !== "string" || typeof invoiceName !== "string") return row
  return {
    ...row,
    cells: {
      ...row.cells,
      item: (
        <span className="mi-dish">
          <MenuPhoto frame={ingredientPhoto(invoiceName)} alt={name} className="mi-photo--line" />
          <span>{name}</span>
        </span>
      ),
    },
  } as R
}
