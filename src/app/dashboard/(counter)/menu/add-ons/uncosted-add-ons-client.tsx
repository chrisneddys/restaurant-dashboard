"use client"

import { useState } from "react"
import { useRouter } from "next/navigation"
import { Section, useSurfaceHref } from "@/components/counter"
import { Answer, BigNumber, BigNumbers, Button, ButtonRow, useAct } from "@/components/counter/ui"
import { setAddOnRecipe } from "@/lib/counter/actions/add-ons"
import type { SectionSources } from "@/lib/counter/adapters/types"
import type { UncostedAddOnsData, UncostedAddOnsSections, UncostedRow } from "@/lib/counter/adapters/uncosted-add-ons"
import { Capped, MoneyPage, OpenRow, OpenRows } from "@/app/dashboard/(counter)/money-ui"
import { Block, ReadRow, RecordHead } from "@/app/dashboard/(counter)/record-ui"

/** Add-ons food cost counts as nothing, and the one step that gives each a cost. */
export function UncostedAddOnsClient({ store, sections }: { store: string; sections: SectionSources<UncostedAddOnsSections> }) {
  return (
    <MoneyPage>
      <RecordHead title="Add-ons without a cost" sub={`${store}, last 30 days`} leaf="Add-ons" />
      <Section bare title="Add-ons without a cost" data={sections.addOns}>
        {(d) => <Body d={d} />}
      </Section>
    </MoneyPage>
  )
}

function Body({ d }: { d: UncostedAddOnsData }) {
  const href = useSurfaceHref()
  const [open, setOpen] = useState<string | null>(d.rows.find((r) => r.skuId !== null)?.key ?? null)
  return (
    <div className="lk-page">
      <Answer>{d.sentence}</Answer>
      <BigNumbers>
        <BigNumber label="Need a recipe" value={String(d.need)} />
        <BigNumber label="Sold without a cost" value={d.sales} />
        <BigNumber label="Already have a cost" value={String(d.costed)} />
      </BigNumbers>
      <div className="lk-two">
        {d.rows.length > 0 ? (
          <Block title="Need a recipe" note="most sold first">
            <Capped rows={d.rows} cap={8} noun="add-ons">
              {(shown) => (
                <OpenRows label="Need a recipe">
                  {shown.map((r) =>
                    r.skuId === null ? (
                      <ReadRow key={r.key} title={r.name} sub={`${r.sub}. The register sent no item code for these, so they can’t be tied to a recipe`} end={`${r.uses} rung`} />
                    ) : r.key === open ? (
                      <SetRecipe key={r.key} r={r} skuId={r.skuId} recipes={d.recipes} />
                    ) : (
                      <OpenRow key={r.key} lead={r.uses} title={r.name} sub={r.sub} end="Set recipe" onClick={() => setOpen(r.key)} />
                    ),
                  )}
                </OpenRows>
              )}
            </Capped>
          </Block>
        ) : null}
        {d.unpriced.length > 0 ? (
          <Block title="Have a recipe, still no cost">
            <Capped rows={d.unpriced} cap={8} noun="recipes">
              {(shown) => (
                <OpenRows label="Still no cost">
                  {shown.map((r) => (
                    <OpenRow key={r.key} title={r.name} sub={r.sub} href={href(r.href)} />
                  ))}
                </OpenRows>
              )}
            </Capped>
          </Block>
        ) : null}
      </div>
    </div>
  )
}

function SetRecipe({ r, skuId, recipes }: { r: UncostedRow; skuId: string; recipes: UncostedAddOnsData["recipes"] }) {
  const router = useRouter()
  const href = useSurfaceHref()
  const { act, stateOf, busy, error } = useAct()
  const [recipeId, setRecipeId] = useState("")
  const id = `recipe-${r.key}`
  return (
    <li className="lk-review">
      <p className="lk-quote">{r.name}</p>
      <p className="lk-meta">
        Rung {r.uses} times. {r.sub}
      </p>
      <div className="lk-field">
        <label htmlFor={id}>Use a recipe you have</label>
        <select id={id} className="lk-input" value={recipeId} onChange={(e) => setRecipeId(e.target.value)}>
          <option value="">Pick a recipe</option>
          {recipes.map((x) => (
            <option key={x.id} value={x.id}>
              {x.name}
            </option>
          ))}
        </select>
      </div>
      <ButtonRow>
        <Button variant="primary" disabled={!recipeId || busy} state={stateOf("use")} doneLabel="Saved" onClick={() => act("use", () => setAddOnRecipe(skuId, { recipeId }))}>
          Save
        </Button>
        <Button
          disabled={busy}
          state={stateOf("new")}
          onClick={() =>
            act("new", async () => {
              const res = await setAddOnRecipe(skuId, { start: "recipe" })
              if (res.ok) router.push(href(`/dashboard/recipes/${res.recipeId}`))
              return res
            })
          }
        >
          Write a new recipe
        </Button>
        <Button disabled={busy} state={stateOf("nothing")} doneLabel="Saved" onClick={() => act("nothing", () => setAddOnRecipe(skuId, { start: "nothing" }))}>
          It costs nothing
        </Button>
      </ButtonRow>
      {error ? <p className="lk-err" role="alert">{error === "network" ? "Couldn’t save. Try again." : error}</p> : null}
      <p className="lk-note">This counts at every store, from the next food cost update.</p>
    </li>
  )
}
