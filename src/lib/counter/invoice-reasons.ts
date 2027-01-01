import { titleCase } from "@/lib/counter/format"

/**
 * The words for a `ReviewReason.kind` (`src/lib/invoice-sanity.ts`), in one
 * place so the Needs you queue, the invoice page and the email say a reason
 * the same way. `label` stands alone; `ask` is what to do about it.
 */
const REASON: Record<string, { label: string; ask: string }> = {
  no_lines: { label: "No lines were read from the PDF", ask: "Open the PDF. Nothing on this delivery is in food cost yet." },
  total_reconciliation: { label: "The lines don't add up to the total", ask: "Compare the lines with the PDF. One may be missing, read twice or misread." },
  wrong_total: { label: "The total doesn't match the rest of the bill", ask: "Check the total on the PDF. It may be misread, or have an older balance in it." },
  line_math: { label: "A line's price and quantity don't match its total", ask: "Check that line against the PDF. The quantity or the price looks misread." },
  pack_shape: { label: "A case size looks misread", ask: "Check that line's case size against the PDF." },
  date_suspect: { label: "The date looks wrong", ask: "The date we read doesn't fit the day the email came. Check it against the PDF." },
  low_match_confidence: { label: "Not sure which store this is for", ask: "The delivery address only partly matched." },
  no_store_match: { label: "No store matched the address", ask: "Pick the store before you approve it." },
  not_a_supplier: { label: "Not a supply delivery", ask: "First bill from this sender, with no delivery address on it. Check it is a real supplier before you pay anything." },
  not_an_invoice: { label: "Not an invoice", ask: "It is a letter, a statement or a receipt, so its money is not counted." },
  duplicate_bill: { label: "A copy of a bill already here", ask: "It came in a second email, so its money is not counted twice." },
  corrected_bill: { label: "A corrected copy of a bill already here", ask: "The total changed. Only the first copy is counted until you pick this one." },
  replaced_bill: { label: "Replaced by a corrected copy", ask: "The corrected copy is counted instead." },
  junk_mail: { label: "Found in the junk mail folder", ask: "Nothing from it is counted. Check who sent it, and approve it only if it is a real bill." },
  new_sender: { label: "Sent from a new address", ask: "This address has not sent this vendor's bills before. Check with the vendor before you approve or pay it." },
  unreadable_pdf: { label: "The PDF could not be read", ask: "Nothing from it was counted. Open the PDF and enter the bill by hand if it is one." },
  unknown: { label: "Needs a look", ask: "Check it against the PDF." },
}

export function reasonLabel(kind: string): string {
  return REASON[kind]?.label ?? titleCase(kind.replace(/_/g, " "))
}

/**
 * One stored reason as a sentence and what to do. Built from the kind and the
 * line numbers, never the stored message, which is written for a log. The one
 * exceptions are a store question that names two stores and the address a bill
 * came from: only the message knows which.
 */
export function reasonWords(
  r: { kind: string; message: string; lines: readonly number[] },
  store: string | null,
): { title: string; body: string } {
  const one = r.lines.length === 1 ? `line ${r.lines[0]}` : null
  if (r.kind === "low_match_confidence") {
    const named = r.message !== "" && !r.message.includes("%")
    return { title: store ? `Is this ${store}?` : reasonLabel(r.kind), body: named ? r.message : REASON[r.kind].ask }
  }
  if (r.kind === "new_sender") return { title: reasonLabel(r.kind), body: r.message || REASON[r.kind].ask }
  const title =
    one && r.kind === "pack_shape"
      ? `The case size on ${one} looks misread`
      : one && r.kind === "line_math"
        ? `The price and quantity on ${one} don't match its total`
        : reasonLabel(r.kind) + (r.lines.length > 0 ? ` (${one ?? `lines ${r.lines.join(", ")}`})` : "")
  return { title, body: REASON[r.kind]?.ask ?? "Check it against the PDF." }
}
