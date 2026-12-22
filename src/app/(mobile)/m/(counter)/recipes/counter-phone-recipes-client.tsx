"use client"

import { IntentLink as Link } from "@/components/counter/shell/intent-link"
import { phoneHref } from "@/lib/phone-routes"
import { MList, MStrip, Section, useCounterTransition } from "@/components/counter"
import type { RecipesSections } from "@/lib/counter/adapters/recipes"
import type { SectionSources } from "@/lib/counter/adapters/types"
import { PageTabs } from "@/components/counter/ui"
import { RecipesPlainView } from "@/app/dashboard/(counter)/recipes/recipes-plain-ui"
import { RecipesToppingsView } from "@/app/dashboard/(counter)/recipes/recipes-toppings-ui"

/**
 * Recipes, on a phone — `P.recipes.phone()`
 * (`docs/counter/counter-prototype.html:6136`): the title, a two-cell strip, a
 * list, and one button.
 *
 * The prototype's list is headed "Recent" and its button reads "Confirm 9
 * recipes". Neither survives contact with this account. Nothing has been
 * created in four months, so "recent" would be a list of things from April;
 * and the nine are AI-generated recipes that do not exist here. The list is
 * ordered worst-first instead — plates with no lines, then by what they sold —
 * and the button goes to the plate that costs nothing, because a phone gets
 * one button and that is the one thing on this page nobody is looking for.
 */
export function CounterPhoneRecipesClient({
  sections,
}: {
  sections: SectionSources<RecipesSections>
}) {
  const { pending } = useCounterTransition()

  return (
    <>
      {/* The page's own NAME is a constant, so it is drawn in every state.
          Inside the section it was not: a failed headline left this phone
          page with no title at all, showing "Recipes unavailable" where
          its name belongs. Only the sub-line needs the data. Same rule the
          desk states on /dashboard/decisions — "the head is drawn in every
          state, including before that data exists". `Section bare` emits no
          DOM of its own, so the ready-state markup is unchanged. */}
      <div>
        <h2 className="mtitle">Recipes</h2>
        <Section bare title="Recipes" data={sections.headline} pending={pending}>
          {(h) => (
            <p className="msub">
              {h.cells[0].value} · {h.cells[1].value} confirmed
            </p>
          )}
        </Section>
      </div>

      <PageTabs
        label="Recipe views"
        tabs={[
          {
            key: "summary",
            label: "Summary",
            content: (
              <>
                <Section bare title="Recipes in a sentence" data={sections.plain} pending={pending}>
                  {(p) => <RecipesPlainView p={p} />}
                </Section>
              </>
            ),
          },
          {
            key: "all",
            label: "Worst first",
            content: (
              <>
                <Section bare title="The figures" data={sections.headline} pending={pending}>
                  {(h) => <MStrip cells={h.phoneCells} />}
                </Section>

                <Section title="Worst first" meta={(r) => r.meta} data={sections.recent} pending={pending}>
                  {(r) => <MList rows={r.rows} />}
                </Section>
              </>
            ),
          },
          {
            key: "toppings",
            label: "Toppings",
            content: (
              <Section bare title="Toppings and add-ons" data={sections.toppings} pending={pending}>
                {(t) => <RecipesToppingsView t={t} />}
              </Section>
            ),
          },
          {
            key: "confirm",
            label: "To confirm",
            content: (
              <>
                <Section bare title="Needs confirming" data={sections.work} pending={pending}>
                  {(w) => (
                    <Link className="mbtn mbtn--primary" href={phoneHref(w.items[0]?.href ?? "/dashboard/recipes")}>
                      {w.items[0] ? w.items[0].title : "The catalogue"}
                    </Link>
                  )}
                </Section>
              </>
            ),
          },
        ]}
      />
    </>
  )
}
