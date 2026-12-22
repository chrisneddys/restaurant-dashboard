import { EMAIL } from "@/lib/email-colors"
import { escapeEmailHtml as esc } from "@/lib/checks/email"
import { reasonLabel } from "@/lib/counter/invoice-reasons"
import { invoiceHref } from "@/lib/counter/links"

/**
 * "An invoice needs checking": sent once, the moment the sync files an invoice
 * it could not prove, to the owners who have "Invoice review" on in Settings.
 * Each invoice carries its own button to that invoice, never to the list.
 * Pure: the read and the send are `invoice-check-send.ts`.
 */

export type InvoiceToCheck = {
  id: string
  vendor: string
  number: string
  store: string | null
  /** `YYYY-MM-DD`, or null when the bill has no readable date. */
  day: string | null
  total: number
  reasons: string[]
}

/** Invoices drawn in full; a bigger batch says how many more and links to the queue. */
export const SHOWN = 5

const money = (n: number) => n.toLocaleString("en-US", { style: "currency", currency: "USD" })
const dayWords = (d: string) =>
  new Date(`${d}T00:00:00Z`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" })
const nameOf = (i: InvoiceToCheck) => (i.number ? `${i.vendor} #${i.number}` : i.vendor)
const factsOf = (i: InvoiceToCheck) =>
  [i.store ?? "No store matched", i.day ? dayWords(i.day) : "No date", i.total === 0 ? "No total read" : money(i.total)].join(", ")
const whyOf = (i: InvoiceToCheck) => {
  const labels = [...new Set(i.reasons.map(reasonLabel))]
  return labels.length > 0 ? `${labels.join(". ")}.` : "The app could not prove its total."
}

export function checkSubject(list: InvoiceToCheck[]): string {
  return list.length === 1 ? `Needs checking: ${nameOf(list[0])}` : `${list.length} invoices need checking`
}

const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif"
const FOOTER = "Its cost isn’t used in your food prices until you’ve checked it. To stop these, turn off “Invoice review” in Settings."

export function invoiceCheckEmail(list: InvoiceToCheck[], base: string): { subject: string; html: string; text: string } {
  const baseUrl = base.replace(/\/+$/, "")
  const subject = checkSubject(list)
  const shown = list.slice(0, SHOWN)
  const more = list.length - shown.length
  const head = list.length === 1 ? "One invoice needs checking" : `${list.length} invoices need checking`
  const lead = `The app read ${list.length === 1 ? "it" : "them"} but couldn’t be sure of ${list.length === 1 ? "it" : "them"}.`
  const font = `font-family:${FONT}`

  const card = (i: InvoiceToCheck) => `<tr><td style="padding:16px 20px;background:${EMAIL.surface};border-top:1px solid ${EMAIL.line};${font}">
<div style="font-size:18px;font-weight:bold;color:${EMAIL.ink}">${esc(nameOf(i))}</div>
<div style="font-size:14px;line-height:1.5;color:${EMAIL.ink2};margin-top:2px">${esc(factsOf(i))}</div>
<div style="font-size:15px;line-height:1.5;color:${EMAIL.ink};margin-top:8px">${esc(whyOf(i))}</div>
<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin-top:12px"><tr><td style="background:${EMAIL.ink};border-radius:22px"><a href="${esc(baseUrl + invoiceHref(i.id))}" style="display:inline-block;padding:11px 20px;${font};font-size:15px;font-weight:bold;color:${EMAIL.surface};text-decoration:none">Check this invoice</a></td></tr></table>
</td></tr>`

  const html = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><meta name="supported-color-schemes" content="light"><title>${esc(subject)}</title></head>
<body style="margin:0;padding:0;background:${EMAIL.paper}">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${EMAIL.paper}"><tr><td align="center" style="padding:16px 8px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:600px;background:${EMAIL.surface};border:1px solid ${EMAIL.line};border-radius:12px;border-collapse:separate">
<tr><td style="padding:20px 20px 18px;background:${EMAIL.surface};${font}">
<img src="${esc(`${baseUrl}/logo-ai.png`)}" width="190" height="50" alt="Chris N Eddy's AI" style="display:block;width:190px;height:auto;border:0;margin-bottom:16px;color:${EMAIL.ink}">
<div style="font-size:24px;line-height:1.25;font-weight:bold;color:${EMAIL.ink}">${esc(head)}</div>
<div style="font-size:15px;line-height:1.5;color:${EMAIL.ink2};margin-top:6px">${esc(lead)}</div>
</td></tr>
${shown.map(card).join("\n")}
${more > 0 ? `<tr><td style="padding:14px 20px;background:${EMAIL.surface};border-top:1px solid ${EMAIL.line};${font};font-size:14px"><a href="${esc(`${baseUrl}/dashboard/invoices`)}" style="color:${EMAIL.ink}">and ${more} more to check</a></td></tr>` : ""}
<tr><td style="padding:14px 20px 18px;background:${EMAIL.surface};border-top:1px solid ${EMAIL.line};${font};font-size:12px;line-height:1.45;color:${EMAIL.ink2}">${esc(FOOTER)}</td></tr>
</table>
</td></tr></table>
</body></html>`

  const text = [
    head,
    lead,
    "",
    ...shown.flatMap((i) => [nameOf(i), factsOf(i), whyOf(i), baseUrl + invoiceHref(i.id), ""]),
    ...(more > 0 ? [`and ${more} more: ${baseUrl}/dashboard/invoices`, ""] : []),
    FOOTER,
  ].join("\n")
  return { subject, html, text }
}
