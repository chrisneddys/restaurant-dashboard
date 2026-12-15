"use server"

import { revalidatePath } from "next/cache"
import {
  acceptMappingProposal,
  generateMappingProposals,
  rejectMappingProposal,
} from "@/app/actions/mapping-proposal-actions"

/**
 * The catalogue and its item pages, desk and phone: the "To link" list, the
 * mapped column and every margin read the proposals and the mappings an
 * accept writes. The underlying actions revalidate the desk catalogue page
 * only (a reject not even that), so this covers both surfaces and the clients
 * need no router.refresh().
 */
function revalidateCatalog() {
  revalidatePath("/dashboard/menu/catalog", "layout")
  revalidatePath("/m/menu/catalog", "layout")
}

export async function decideProposal(
  proposalId: string,
  outcome: "accept" | "reject",
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (outcome === "accept") {
    const result = await acceptMappingProposal(proposalId)
    if (!result.ok) return { ok: false, error: result.error }
    revalidateCatalog()
    return { ok: true }
  }
  /*
   * `rejectMappingProposal` returns a bare `{ ok: boolean }` with no reason —
   * an older convention in `@/app/actions`. The three cases it collapses are
   * "not signed in", "not yours" and "already decided", and the third is the
   * one a reader will actually hit (two tabs, or a double press). The message
   * says that rather than inventing a distinction the action does not make.
   */
  const result = await rejectMappingProposal(proposalId)
  if (!result.ok) return { ok: false, error: "already decided, or not yours" }
  revalidateCatalog()
  return { ok: true }
}

export async function proposeMatches(): Promise<
  { ok: true; created: number; skipped: number } | { ok: false; error: string }
> {
  const result = await generateMappingProposals({})
  if (!result.ok) return { ok: false, error: result.error }
  // Nothing new means nothing on the page changed, so no render either.
  if (result.created > 0) revalidateCatalog()
  return { ok: true, created: result.created, skipped: result.skippedExisting }
}
