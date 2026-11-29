/**
 * The outside services the app calls, in the Usage page's order. `id` is the
 * meter's name for it (`out:<id>`) and what `ServiceKey.service` and
 * `ServiceUsage.service` hold. A plain module: the page adapter and the
 * Usage server actions both read it.
 */
export const SERVICES: readonly { id: string; name: string; use: string; billed?: boolean }[] = [
  { id: "vercel", name: "Vercel", use: "Runs the app: every page, sync and TV check-in." },
  { id: "neon", name: "Neon", use: "The database.", billed: true },
  { id: "upstash", name: "Upstash Redis", use: "Saved answers, request limits and TV check-ins." },
  { id: "r2", name: "Cloudflare R2", use: "Check photos, TV pictures, invoice files and nightly backups." },
  { id: "openai", name: "OpenAI", use: "Ask, thread titles, voice notes and ingredient matching.", billed: true },
  { id: "gemini", name: "Google Gemini", use: "Reads invoice PDFs into line items.", billed: true },
  { id: "resend", name: "Resend", use: "Missed-check alerts, invites and price alerts by email." },
  { id: "pusher", name: "Pusher", use: "Tells each TV the moment its pictures change." },
  { id: "github", name: "GitHub Actions", use: "Runs every scheduled sync and the nightly forecast." },
  { id: "microsoft", name: "Microsoft 365", use: "Reads the invoice mailbox." },
  { id: "otter", name: "Otter", use: "Sales, orders, menu items and ratings." },
  { id: "harri", name: "Harri", use: "Labor hours, positions and time-clock alerts." },
  { id: "predicthq", name: "PredictHQ", use: "Local events that feed the sales forecast." },
  { id: "open-meteo", name: "Open-Meteo", use: "Weather for the forecast." },
  { id: "shop", name: "Shop site", use: "Shop orders and refunds." },
]

export const serviceName = (id: string): string => SERVICES.find((s) => s.id === id)?.name ?? id
