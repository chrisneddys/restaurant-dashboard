"use client"

import { useState, useTransition } from "react"
import { IntentLink as Link } from "@/components/counter/shell/intent-link"
import { useRouter } from "next/navigation"
import { RowLine, Tag, useSurfaceHref } from "@/components/counter"
import { safely } from "@/lib/counter/safely"
import type { InboxCluster } from "@/lib/counter/adapters/ingredients"
import { acceptClusterMatch } from "@/lib/counter/actions/ingredient-match"

/**
 * A REVIEW-INBOX ROW THAT CAN ACTUALLY DECIDE.
 *
 * `P.ingredients` draws each cluster with "Accept" and "Not this", under a
 * section head reading "nothing is written until you decide". This page drew
 * the two buttons and neither decided anything: they were links, one to the
 * invoices list and one — "Not one" — to this very page, so it read as a
 * rejection and did nothing.
 *
 * The note left here said "This application has neither action: nothing in
 * the tree accepts or rejects a cluster… this section needs accept/reject
 * actions, and until it has them its second control cannot be honest. Do not
 * fix this by deleting the button again." Half of that was wrong and it is
 * the half that mattered: `confirmSkuMatch` has been in
 * `@/app/actions/ingredient-match-actions` the whole time and the editorial
 * match-picker called it. See `acceptClusterMatch`.
 *
 * ## A PICKER, NOT A SUGGESTION
 *
 * The prototype's row shows one proposed ingredient and a confidence
 * percentage. We show the catalogue and let the owner choose, because the
 * prototype's own note says why: auto-match runs in shadow mode and is right
 * about 55% of the time on genuinely new products. A single guess would be
 * wrong about half the time and would still be the one wearing the confident
 * tag. The `.mtag` here counts SPELLINGS that agree, which is a fact rather
 * than a prediction.
 *
 * ## THE SECOND BUTTON STAYS A LINK, HONESTLY
 *
 * "Not this" rejects a suggestion. With no suggestion there is nothing to
 * reject, so the second control goes where a person actually goes to find out
 * what the thing is: the invoice the line came from. It is labelled for what
 * it does. Both buttons are the design's; only their labels are ours.
 */
/**
 * The sentinel `<option>` value for "this product is not in the catalogue".
 * A reserved string rather than a nullable choice, because `<select>` carries
 * strings and an empty value already means "nothing picked".
 */
const NEW_INGREDIENT = "__new__"

export function InboxRow({
  cluster,
  candidates,
}: {
  cluster: InboxCluster
  candidates: Array<{ id: string; name: string }>
}) {
  const router = useRouter()
  const href = useSurfaceHref()
  const [saving, startSaving] = useTransition()
  /** An existing ingredient's id, or the sentinel below for "something new". */
  const [choice, setChoice] = useState("")
  /** The name typed when `choice` is NEW — see `acceptClusterMatch`. */
  const [newName, setNewName] = useState("")
  const [said, setSaid] = useState<string | null>(null)

  const accept = () => {
    if (choice === "") {
      setSaid("Pick the ingredient this is, or add it as new.")
      return
    }
    if (choice === NEW_INGREDIENT && newName.trim() === "") {
      setSaid("Name the new ingredient.")
      return
    }
    setSaid(null)
    startSaving(async () => {
      const result = await safely(() => acceptClusterMatch({
        lineIds: cluster.lineIds,
        canonicalIngredientId: choice === NEW_INGREDIENT ? null : choice,
        newName: choice === NEW_INGREDIENT ? newName : null,
        // The catalogue's own default. A cluster's lines carry a vendor unit
        // ("CS", "LB") that is not necessarily what a recipe measures in, and
        // guessing wrong here is the pack-shape bug the ingredient page exists
        // to correct — so the ingredient starts "each" and its own page is
        // where the real unit and price get set.
        newUnit: "each",
      }))
      if (!result.ok) {
        setSaid(result.error)
        return
      }
      // The strip's unmatched count, this list, and the ingredient's own price
      // history all read the lines that just moved.
      router.refresh()
    })
  }

  return (
    <RowLine
      /*
       * THE SELECT'S TRACK IS BOUNDED, OR IT EATS THE NAME.
       *
       * A `<select>`'s intrinsic width is its longest OPTION, and this one
       * lists the whole catalogue — seventy-six ingredients, the longest being
       * "Bag T-Shirt White 12X7X22 17Mic With Warning". Under `auto` that made
       * its track wider than the row it sits in. Measured on the live page in
       * this section's 476px column, the tracks resolved to
       * `0px 96px 506px 49px`: the select claimed 506, and `minmax(0,1fr)` did
       * exactly what it promises and collapsed the NAME to zero.
       *
       * So every row of the review inbox showed a tag and "Match to…" with
       * nothing to say what was being matched — a queue asking an owner to
       * name a product they cannot see — and the wrapped name pushed each row
       * to 145px, which is why five of them filled the column.
       *
       * The caps are sized against what this section actually gets: it sits in
       * the right half of a `.split`, 476px on a 1440 screen. A fixed 96px for
       * a tag reading "7 spellings" and 200px for the select left the name 79px,
       * which is visible but not readable. `auto` on the tag takes what the
       * words need, and 160px is enough select to read the current choice —
       * the dropdown opens at its own width, so no option becomes harder to
       * read for it.
       */
      columns="var(--ig-match-cols, minmax(0,1fr) auto minmax(0,160px) auto)"
      className="ig-match"
      name={cluster.name}
      sub={said ?? cluster.sub}
    >
      <Tag tone={cluster.tone}>
        {cluster.agreement} {cluster.agreement === 1 ? "spelling" : "spellings"}
      </Tag>
      <span className="ig-match__do" style={{ display: "inline-flex", gap: 7, alignItems: "center" }}>
        <select
          className="fld"
          value={choice}
          aria-label={`Match ${cluster.name} to an ingredient`}
          onChange={(e) => setChoice(e.target.value)}
        >
          <option value="">Match to…</option>
          {/* FIRST, not last. An unmatched line is unmatched because nothing
              recognised it, so "this is new" is the likely answer rather than
              the exotic one — the auto-matcher is right about 55% of the time
              on genuinely new products, which is why they end up here. */}
          <option value={NEW_INGREDIENT}>+ Add as a new ingredient</option>
          {candidates.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
        {choice === NEW_INGREDIENT ? (
          <input
            className="fld"
            type="text"
            value={newName}
            placeholder="Name it"
            aria-label="New ingredient name"
            onChange={(e) => setNewName(e.target.value)}
          />
        ) : null}
        <button aria-busy={saving || undefined}
          className="btn"
          type="button"
          style={{ padding: "5px 11px" }}
          disabled={saving}
          onClick={accept}
        >
          Accept
        </button>
      </span>
      <Link
        className="btn btn--quiet"
        style={{ padding: "5px 9px" }}
        href={href("/dashboard/invoices")}
      >
        The lines
      </Link>
    </RowLine>
  )
}
