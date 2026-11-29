"use client"

import { Note, Queue, Section, useCounterTransition, SubNav } from "@/components/counter"
import { PageTabs } from "@/components/counter/ui"
import { PHONE_INGREDIENT_TABS } from "@/lib/counter/nav"
import type { IngredientsSections } from "@/lib/counter/adapters/ingredients"
import type { SectionSources } from "@/lib/counter/adapters/types"
import { InboxRow } from "@/app/dashboard/(counter)/ingredients/inbox-row"
import {
  IngredientsFixList,
  IngredientsPlainHead,
  IngredientsSummaryTab,
} from "@/app/dashboard/(counter)/ingredients/ingredients-plain-ui"
import { IngredientsPricesTab } from "@/app/dashboard/(counter)/ingredients/ingredients-prices-tab"
import { IngredientsPantryTab, IngredientsSpendTab } from "@/app/dashboard/(counter)/ingredients/ingredients-pantry-spend"

/**
 * Ingredients, on a phone: the desk's head and its five tabs in the same
 * order (owner's go 2026-11-28; mock
 * https://claude.ai/artifact/XKRkNUFwGHJEDV3bZm8REB). The blocks lay
 * themselves out from their own width, so price rows stack and the map draws
 * its tall form. The desk's two wide tables (the full catalogue and the
 * modifiers) stay on the desk: a table has no phone form.
 */
export function CounterPhoneIngredientsClient({
  sections,
}: {
  sections: SectionSources<IngredientsSections>
}) {
  const { pending } = useCounterTransition()

  return (
    <>
      <SubNav items={PHONE_INGREDIENT_TABS} label="Ingredients" />

      {/* The page's own name is drawn in every state, before the data. */}
      <div>
        <h2 className="mtitle">Ingredients</h2>
      </div>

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
              <Section bare title="Pantry" data={sections.plain} pending={pending}>
                {(p) => <IngredientsPantryTab p={p} />}
              </Section>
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
                <Section title="Bought, and in no recipe" meta={(w) => w.meta} data={sections.work} pending={pending}>
                  {(w) => <Queue items={w.items} />}
                </Section>
              </>
            ),
          },
        ]}
      />
    </>
  )
}
