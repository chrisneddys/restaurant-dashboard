import type { UsageData } from "@/lib/counter/adapters/monitoring-usage"

/**
 * A made-up, fuller month than production has (counting began 2026-11-28):
 * every source counted from November 3, every hour of today up to 2 pm, and
 * a reading from most services. For exercising the views, not a real figure.
 */
export const SNAPSHOT_NOW = new Date("2026-11-28T22:10:00Z") // 2:10 pm in Los Angeles

const SHARE = { tv: 0.26, dashboard: 0.14, phone: 0.1, crew: 0.4, sync: 0.06, ask: 0.02, other: 0.02 } as const

function day(n: number) {
  return `2026-11-${String(n).padStart(2, "0")}`
}

export function usageSnapshot(): UsageData {
  const days: UsageData["days"] = []
  for (let n = 3; n <= 28; n++) {
    const calls = 9000 + (n % 7 === 0 ? 1900 : 0) + Math.round(900 * Math.sin(n * 1.7))
    for (const [source, share] of Object.entries(SHARE)) {
      days.push({ day: day(n), source, metric: "calls", value: Math.round(calls * share) })
      days.push({ day: day(n), source, metric: "wallMs", value: Math.round(calls * share * (source === "dashboard" ? 180 : 40)) })
      days.push({ day: day(n), source, metric: "dbQueries", value: source === "tv" ? 30 : Math.round(calls * share * 4) })
      days.push({ day: day(n), source, metric: "redisCommands", value: Math.round(calls * share * (source === "tv" ? 3 : 1)) })
    }
    days.push({ day: day(n), source: "all", metric: "cpuMs", value: 600_000 })
    days.push({ day: day(n), source: "sync", metric: "out:otter", value: 60 })
  }
  const hours: UsageData["hours"] = []
  for (let h = 0; h <= 14; h++) {
    // Store hour h on 2026-11-28 is UTC h + 8.
    const at = new Date(Date.UTC(2026, 10, 28, h + 8))
    for (const [source, share] of Object.entries(SHARE)) {
      const busy = h >= 10 ? 1 : h >= 6 ? 0.5 : 0.1
      hours.push({ hour: at, source, value: Math.round(600 * share * busy) })
    }
  }
  const at = new Date("2026-11-28T20:00:00Z")
  const r = (service: string, metric: string, value: number) => ({ service, metric, value, ok: true, note: null, capturedAt: at })
  return {
    now: SNAPSHOT_NOW,
    days,
    hours,
    readings: [
      r("upstash", "commands", 212_400),
      r("resend", "sentToday", 12),
      r("resend", "sent", 286),
      r("r2", "storedBytes", 891_289_749),
      r("neon", "computeSeconds", 58 * 3600),
      r("vercel", "cpuDashboard", 4 * 3600 + 30 * 60),
    ],
    keys: [
      { id: "k1", service: "microsoft", label: "Sign-in secret", endsAt: new Date("2027-01-08T00:00:00Z"), note: null },
      { id: "k2", service: "vercel", label: "Deploy token", endsAt: null, note: "Never ends" },
    ],
    aiToday: 6.4,
    aiMonth: 142,
    connections: 4,
    tvSockets: 6,
    pendingSeen: true,
  }
}
