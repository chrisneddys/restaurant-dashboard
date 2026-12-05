/**
 * Store check email, sent through Resend's HTTP API: the crew PIN email and
 * the owners' report on each submitted check (report.ts).
 *
 * Needs RESEND_API_KEY and a sender on a domain Resend has verified
 * (CHECKS_EMAIL_FROM, else EMAIL_FROM). Without them the send reports that
 * email is not set up, and the owner can still read the PIN off the Crew &
 * PINs page and hand it over.
 */

import { shortStoreName } from "./names"

export type PinEmail = {
  to: string
  firstName: string
  storeName: string
  pin: string
  link: string
}

export type SendResult = { ok: true } | { ok: false; reason: string }

export function emailConfigured(): boolean {
  return Boolean(process.env.RESEND_API_KEY && (process.env.CHECKS_EMAIL_FROM || process.env.EMAIL_FROM))
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)
}

const STEPS_EN = [
  "Tap <b>Open store checks</b> (or scan the poster).",
  "Type your PIN.",
  "Tap each task when it's done. Take a photo when it asks.",
  "Something wrong? Tap <b>⋯</b> on the task and leave a note.",
  "Tap <b>Submit</b> at the bottom when you finish.",
]
const STEPS_ES = [
  "Toca <b>Abrir revisiones</b> abajo (o escanea el póster QR).",
  "Escribe tu PIN.",
  "Toca cada tarea cuando esté hecha. Toma una foto cuando lo pida.",
  "¿Algo mal? Toca <b>⋯</b> en la tarea y deja una nota.",
  "Toca <b>Submit</b> al final cuando termines.",
]
const plain = (s: string) => s.replace(/<\/?b>/g, "")

/**
 * The crew PIN email (owner-approved layout 2026-11-29): PIN shown big, one
 * button to the check page, five steps, the forgot-PIN tip, then the same in
 * Spanish. Email clients ignore <style>, so everything is inline on tables.
 * Without a link (store has no check code yet) the buttons are left out and
 * step 1 points at the poster alone.
 */
export function pinEmailContent(e: PinEmail): { subject: string; text: string; html: string } {
  const place = shortStoreName(e.storeName)
  const subject = `Your PIN and link for store checks · ${place}`
  const stepsEn = e.link ? STEPS_EN : ["Scan the QR poster in the store.", ...STEPS_EN.slice(1)]
  const stepsEs = e.link ? STEPS_ES : ["Escanea el póster QR en la tienda.", ...STEPS_ES.slice(1)]

  const text = [
    `Hi ${e.firstName},`,
    "",
    `Your PIN for store checks at ${e.storeName}: ${e.pin}`,
    "Only for you. Your name goes on every check you send.",
    ...(e.link ? ["", `Open store checks: ${e.link}`] : []),
    "",
    "How it works:",
    ...stepsEn.map((s, i) => `${i + 1}. ${plain(s)}`),
    "",
    `Forgot your PIN? Tap "Forgot?" on the check page and we'll email it to you again.`,
    "",
    "— En español —",
    `Tu PIN es ${e.pin}`,
    ...stepsEs.map((s, i) => `${i + 1}. ${plain(s)}`),
    "",
    `¿Olvidaste tu PIN? Toca "¿Lo olvidaste?" en la página y te lo enviamos otra vez. Tu PIN es solo para ti.`,
    ...(e.link ? ["", `Abrir revisiones: ${e.link}`] : []),
  ].join("\n")

  const ink = "#1d1b18"
  const muted = "#8a837a"
  const paper = "#f4f1ec"
  const red = "#b5382c"
  const eyebrow = `font-size:12px;letter-spacing:1.5px;text-transform:uppercase;color:${muted}`
  const link = escapeHtml(e.link)
  const button = (label: string) =>
    `<a href="${link}" style="display:block;background:${ink};color:#ffffff;text-decoration:none;font-weight:bold;font-size:17px;padding:15px;border-radius:8px;text-align:center">${label}</a>`
  const steps = (list: string[]) =>
    `<table role="presentation" cellpadding="0" cellspacing="0" style="font-size:15px;line-height:1.45">${list
      .map(
        (s, i) =>
          `<tr><td valign="top" style="padding:4px 10px 4px 0;font-weight:bold;color:${red}">${i + 1}</td><td style="padding:4px 0">${s}</td></tr>`,
      )
      .join("")}</table>`
  const pin = escapeHtml(e.pin)

  const html = `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${paper};padding:16px 0"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;background:#ffffff;border-radius:10px;font-family:Arial,Helvetica,sans-serif;color:${ink}">
<tr><td style="padding:22px 22px 6px">
<div style="${eyebrow}">Chris N Eddy's · ${escapeHtml(place)}</div>
<div style="font-size:22px;font-weight:bold;margin-top:6px">Hi ${escapeHtml(e.firstName)}, here's how to do store checks</div>
</td></tr>
<tr><td style="padding:14px 22px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${paper};border-radius:8px"><tr><td align="center" style="padding:16px">
<div style="${eyebrow}">Your PIN</div>
<div style="font-size:38px;font-weight:bold;letter-spacing:10px;margin-top:4px">${pin}</div>
<div style="font-size:13px;color:${muted}">Only for you. Your name goes on every check you send.</div>
</td></tr></table>
</td></tr>
${
  e.link
    ? `<tr><td align="center" style="padding:4px 22px 6px">${button("Open store checks")}<div style="font-size:12px;color:${muted};margin-top:8px">or scan the QR poster in the store</div></td></tr>`
    : ""
}
<tr><td style="padding:12px 22px 4px;font-size:15px;line-height:1.5">
<div style="font-weight:bold;margin-bottom:6px">How it works</div>
${steps(stepsEn)}
<div style="font-size:13px;color:${muted};margin-top:8px">Forgot your PIN? Tap "Forgot?" on the check page and we'll email it to you again.</div>
</td></tr>
<tr><td style="padding:14px 22px"><div style="border-top:1px solid #e6e1d8"></div></td></tr>
<tr><td style="padding:0 22px 4px;font-size:15px;line-height:1.5">
<div style="${eyebrow}">En español</div>
<div style="font-size:19px;font-weight:bold;margin:4px 0 8px">Tu PIN es <span style="letter-spacing:4px">${pin}</span></div>
${steps(stepsEs)}
<div style="font-size:13px;color:${muted};margin-top:8px">¿Olvidaste tu PIN? Toca "¿Lo olvidaste?" en la página y te lo enviamos otra vez. Tu PIN es solo para ti.</div>
</td></tr>
${
  e.link
    ? `<tr><td align="center" style="padding:14px 22px 22px">${button("Abrir revisiones")}<div style="font-size:12px;color:${muted};margin-top:10px;word-break:break-all">${escapeHtml(e.link.replace(/^https?:\/\//, ""))}</div></td></tr>`
    : `<tr><td style="padding:0 0 18px"></td></tr>`
}
</table>
</td></tr></table>`
  return { subject, text, html }
}

/** m•••••@gmail.com: enough for the owner of the inbox to recognise it, not enough to learn it. */
export function maskEmail(email: string): string {
  const at = email.lastIndexOf("@")
  if (at < 1) return "•••"
  return `${email[0]}•••••${email.slice(at)}`
}

export async function sendPinEmail(e: PinEmail): Promise<SendResult> {
  return sendEmail({ to: [e.to], ...pinEmailContent(e) })
}

/**
 * Several PIN emails in one Resend batch call (up to 100 per call), so
 * "Email all PINs" is one request instead of one per person and stays under
 * Resend's per-second limit. All or nothing: Resend accepts or refuses the
 * whole batch.
 */
export async function sendPinEmails(list: PinEmail[]): Promise<SendResult> {
  const key = process.env.RESEND_API_KEY
  const from = process.env.CHECKS_EMAIL_FROM || process.env.EMAIL_FROM
  if (!key || !from) return { ok: false, reason: "Email isn't set up for the dashboard yet" }
  if (list.length === 0) return { ok: false, reason: "Nobody to send it to" }
  try {
    for (let i = 0; i < list.length; i += 100) {
      const body = list.slice(i, i + 100).map((e) => ({ from, to: [e.to], ...pinEmailContent(e) }))
      const res = await fetch("https://api.resend.com/emails/batch", {
        method: "POST",
        headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      })
      if (!res.ok) {
        const text = await res.text().catch(() => "")
        console.warn(`[checks.email] Resend batch ${res.status}: ${text.slice(0, 200)}`)
        return { ok: false, reason: "The email service refused the message" }
      }
    }
    return { ok: true }
  } catch (err) {
    console.warn("[checks.email] batch send failed", err)
    return { ok: false, reason: "Couldn't reach the email service" }
  }
}

export function escapeEmailHtml(s: string): string {
  return escapeHtml(s)
}

/** One message through Resend. Never throws: the reason comes back in words. */
export async function sendEmail(m: { to: string[]; subject: string; text: string; html: string }): Promise<SendResult> {
  const key = process.env.RESEND_API_KEY
  const from = process.env.CHECKS_EMAIL_FROM || process.env.EMAIL_FROM
  if (!key || !from) return { ok: false, reason: "Email isn't set up for the dashboard yet" }
  if (m.to.length === 0) return { ok: false, reason: "Nobody to send it to" }

  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from, to: m.to, subject: m.subject, text: m.text, html: m.html }),
    })
    if (!res.ok) {
      const body = await res.text().catch(() => "")
      console.warn(`[checks.email] Resend ${res.status}: ${body.slice(0, 200)}`)
      return { ok: false, reason: "The email service refused the message" }
    }
    return { ok: true }
  } catch (err) {
    console.warn("[checks.email] send failed", err)
    return { ok: false, reason: "Couldn't reach the email service" }
  }
}
