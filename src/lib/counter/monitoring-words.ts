/**
 * Plain words for the Monitoring page (mock
 * https://claude.ai/artifact/2ssAGD4xF8ron1V511nDuk): what each automatic job
 * is called, what an error means, and what a page is called. In a plain
 * module, not the client view, because the server page reads `?tab=` with
 * `monitoringTabOf` and the adapter names jobs with `jobWords`.
 *
 * Nothing here is a figure; it is the vocabulary the figures are said in. A
 * job or error this file has never heard of still gets a readable name, never
 * its code name alone.
 */

export const MONITORING_PLAIN_TABS = [
  { key: "summary", label: "Summary" },
  { key: "syncs", label: "Syncs" },
  { key: "problems", label: "Problems" },
  { key: "spending", label: "Spending" },
  { key: "forecasts", label: "Forecasts" },
] as const
export type MonitoringTab = (typeof MONITORING_PLAIN_TABS)[number]["key"]

/**
 * The tab bar Monitoring shows: its five views, then Agents, which is its own
 * page (`/agents` under the same base) and not a view of this one. The owner
 * looks for the agent team in this bar (2026-12-12), so it sits here as a
 * link, and the Agents page draws the same bar with itself picked.
 */
export function monitoringBarItems(base: string): { key: string; label: string; href: string }[] {
  return [
    ...MONITORING_PLAIN_TABS.map((t) => ({ key: t.key, label: t.label, href: t.key === "summary" ? base : `${base}?tab=${t.key}` })),
    { key: "agents", label: "Agents", href: `${base}/agents` },
  ]
}

export function monitoringTabOf(value: string | string[] | undefined): MonitoringTab {
  const v = Array.isArray(value) ? value[0] : value
  return MONITORING_PLAIN_TABS.some((t) => t.key === v) ? (v as MonitoringTab) : "summary"
}

export type MonIcon =
  | "cart"
  | "chart"
  | "clock"
  | "mail"
  | "plate"
  | "bell"
  | "crystal"
  | "shield"
  | "people"
  | "store"
  | "sync"
  | "page"
  | "wave"
  | "coin"

/** What a job does for the owner: brings data in, works out figures, or keeps things safe. */
export type JobGroup = "in" | "figures" | "safe"

export const JOB_GROUP_TITLES: Record<JobGroup, string> = {
  in: "Brings data in",
  figures: "Works out figures",
  safe: "Keeps things safe",
}

interface JobWords {
  name: string
  group: JobGroup
  icon: MonIcon
  /** One line: what it does, and what you would notice if it stopped. */
  does: string
}

const JOB_WORDS: Record<string, JobWords> = {
  "otter.orders.sync": {
    name: "Sales from Otter",
    group: "in",
    icon: "cart",
    does: "Brings every order from the stores into the dashboard. If it stops, Overview and P&L stop moving.",
  },
  "otter.metrics.sync": {
    name: "Sales totals from Otter",
    group: "in",
    icon: "chart",
    does: "Brings each day's sales totals by platform, which P&L and Overview add up.",
  },
  "otter.hourly.sync": {
    name: "Hour-by-hour sales",
    group: "in",
    icon: "chart",
    does: "Brings sales by the hour, for today's numbers and the busy-hour charts.",
  },
  "otter.stores": {
    name: "Store list from Otter",
    group: "in",
    icon: "store",
    does: "Checks which stores Otter knows about, so a new store starts syncing.",
  },
  "otter.orders.drain": {
    name: "Late orders catch-up",
    group: "in",
    icon: "cart",
    does: "Fills in older orders that Otter sent late.",
  },
  "harri-labor-sync": {
    name: "Labor from Harri",
    group: "in",
    icon: "clock",
    does: "Brings clocked hours and pay, for labor cost and the Labor pages.",
  },
  "harri-employee-sync": {
    name: "Crew list from Harri",
    group: "in",
    icon: "people",
    does: "Brings who works at each store.",
  },
  "harri-schedule-sync": {
    name: "Schedules from Harri",
    group: "in",
    icon: "clock",
    does: "Brings who is scheduled to work when.",
  },
  "invoices.email.sync": {
    name: "Invoices from email",
    group: "in",
    icon: "mail",
    does: "Reads vendor invoices from the inbox, for food cost and the Invoices page.",
  },
  "cogs.sweep": {
    name: "Food cost",
    group: "figures",
    icon: "plate",
    does: "Works out each day's food cost from recipes and invoice prices.",
  },
  "cogs.stores": {
    name: "Food cost per store",
    group: "figures",
    icon: "plate",
    does: "Splits food cost by store, for each store's P&L.",
  },
  "checks.alerts": {
    name: "Store check reminders",
    group: "figures",
    icon: "bell",
    does: "Sends store check reminders and closes checks that are past due.",
  },
  "proposals.generate": {
    name: "Suggestions",
    group: "figures",
    icon: "page",
    does: "Writes the suggestions you see on Decisions.",
  },
  "alerts.ingest": {
    name: "Alerts",
    group: "figures",
    icon: "bell",
    does: "Looks for unusual sales and items, for the Alerts page.",
  },
  "ml.operator-gate-check": {
    name: "Forecast check",
    group: "figures",
    icon: "crystal",
    does: "Checks each day that the forecasts are still landing close.",
  },
  "harri.signin-age": {
    name: "Harri sign-in check",
    group: "safe",
    icon: "clock",
    does: "Notes when the Harri sign-in was last renewed, so this page can count down to the day it runs out.",
  },
  "harri.signin-reminder": {
    name: "Harri sign-in reminder",
    group: "safe",
    icon: "mail",
    does: "Emails you once a day from a week before the Harri sign-in runs out, until it is renewed.",
  },
  "db.backup": {
    name: "Database backup",
    group: "safe",
    icon: "shield",
    does: "Saves a full copy of your data every night.",
  },
  "maintenance.retention": {
    name: "Old data cleanup",
    group: "safe",
    icon: "shield",
    does: "Clears old logs and check photos once they pass their keep date.",
  },
  "monitoring.db-snapshot": {
    name: "Database size check",
    group: "safe",
    icon: "chart",
    does: "Records how big the database is each day.",
  },
  "monitoring.r2-snapshot": {
    name: "Photo storage check",
    group: "safe",
    icon: "chart",
    does: "Records how much photo storage is used each day.",
  },
  "usage.rollup": {
    name: "Usage count",
    group: "safe",
    icon: "chart",
    does: "Adds up how much of each outside service the app used, for the Usage page.",
  },
}

/** Where a job sits in its group: the order above, most important first; unknown jobs last. */
export function jobRank(code: string): number {
  const i = Object.keys(JOB_WORDS).indexOf(code)
  return i === -1 ? Number.MAX_SAFE_INTEGER : i
}

/** "harri-labor-sync" -> "Harri labor sync": readable when this file has never heard of a job. */
function humanize(code: string): string {
  const words = code.replace(/[._-]+/g, " ").trim()
  return words.charAt(0).toUpperCase() + words.slice(1)
}

export function jobWords(code: string): JobWords {
  return (
    JOB_WORDS[code] ?? {
      name: humanize(code),
      group: "figures",
      icon: "sync",
      does: "An automatic job the app runs on its own.",
    }
  )
}

/* ── pages ────────────────────────────────────────────────────────────── */

const PAGE_NAMES: Record<string, string> = {
  "/dashboard": "Overview",
  "/m": "Phone home",
  "/dashboard/pnl": "P&L",
  "/m/pnl": "P&L on the phone",
  "/dashboard/admin/monitoring": "Monitoring",
  "/dashboard/admin/monitoring/usage": "Usage",
  "/m/monitoring/usage": "Usage on the phone",
  "/dashboard/count": "Inventory, This week",
  "/m/count": "Inventory, This week on the phone",
  "/dashboard/count/setup": "Items & sizes",
  "/m/count/setup": "Items & sizes on the phone",
  "/m/count/walk": "Count walk on the phone",
  "/dashboard/count/history": "Inventory history",
  "/m/count/history": "Inventory history on the phone",
  "/dashboard/count/order": "Inventory, To order",
  "/m/count/order": "Inventory, To order on the phone",
  // Gone since 2026-12-26; kept for the days recorded under it.
  "/m/count/store/[storeId]": "Inventory for one store on the phone",
  "/dashboard/checks/checklists": "Store checklists",
}

const ID_LIKE = /^(\[.+\]|[0-9]+|c[a-z0-9]{20,}|[0-9a-f-]{20,})$/i

/** A route as the owner would name the page: "/m/count/walk" -> "Count walk on the phone". */
export function pageName(route: string | null | undefined): string {
  if (!route) return "a page"
  const path = route.split("?")[0].replace(/\/+$/, "") || "/"
  if (PAGE_NAMES[path]) return PAGE_NAMES[path]
  const phone = path === "/m" || path.startsWith("/m/")
  const rest = path
    .replace(/^\/dashboard(\/admin)?/, "")
    .replace(/^\/m/, "")
    .split("/")
    .filter((p) => p && !ID_LIKE.test(p))
    .map((p) => p.replace(/-/g, " "))
  if (rest.length === 0) return phone ? "Phone home" : "Overview"
  const name = rest.join(" ")
  const cased = name.charAt(0).toUpperCase() + name.slice(1)
  return phone ? `${cased} on the phone` : cased
}

/* ── errors ───────────────────────────────────────────────────────────── */

interface ErrorCause {
  /** Groups errors that mean the same thing to the owner. */
  key: string
  title: string
  /** What it means, or what to do. */
  hint: string
  icon: MonIcon
  /** When the cause is a job, the job's code name, so its current state can be read. */
  job?: string
}

/**
 * What an error means, in words. The raw message stays in the database for
 * whoever fixes the app; this is what the owner reads.
 */
export function causeOf(source: string, message: string, route?: string | null): ErrorCause {
  const msg = message ?? ""
  const src = source ?? ""

  if (src === "cron.staleness") {
    const job = msg.match(/:\s*([a-z0-9._-]+)\s*\(/i)?.[1]
    const name = job ? jobWords(job).name : "An automatic job"
    return {
      key: `late:${job ?? "job"}`,
      title: `${name} ran late`,
      hint: "It missed its usual time.",
      icon: job ? jobWords(job).icon : "clock",
      job,
    }
  }
  if (src === "cron.failure-streak") {
    const job = msg.match(/"([^"]+)"/)?.[1]
    const times = msg.match(/(\d+)\s+times/)?.[1]
    const name = job ? jobWords(job).name : "An automatic job"
    return {
      key: `streak:${job ?? "job"}`,
      title: `${name} failed ${times ? `${times} times` : "several times"} in a row`,
      hint: "It kept failing on its own schedule.",
      icon: job ? jobWords(job).icon : "sync",
      job,
    }
  }
  // Before the page checks below: a job error that mentions the network is still a job error.
  if (src.startsWith("cron") || src.startsWith("job")) {
    return {
      key: `job:${src}`,
      title: "An automatic job had a problem",
      hint: "See Syncs for which job and whether it works now.",
      icon: "sync",
    }
  }
  // Also before them: a caught error's text says nothing about a page.
  if (src === "log") {
    return {
      key: "log",
      title: "The app hit a problem and carried on",
      hint: "A save, sync or lookup may not have gone through. Filed for the agents to fix.",
      icon: "page",
    }
  }
  if (/is on the client|from the server but/i.test(msg)) {
    // The desk and phone copies of one page are one problem.
    const page = pageName(route).replace(/ on the phone$/, "")
    return {
      key: `broken:${page}`,
      title: route ? `The ${page} page would not open` : "A page would not open",
      hint: "A fault in the app itself; it needs a code fix, not anything from you.",
      icon: "page",
    }
  }
  if (/stream errored|could not finish this suspense|connection (closed|reset)|aborted|network/i.test(msg)) {
    return {
      key: "partway",
      title: "A page stopped loading partway",
      hint: "Usually a weak phone connection. Nothing to do unless it keeps happening.",
      icon: "wave",
    }
  }
  if (src === "section") {
    return {
      key: "section",
      title: "Part of a page could not load",
      hint: "The rest of the page showed; that part offered a Try again.",
      icon: "page",
    }
  }
  return {
    key: `other:${src || "app"}`,
    title: route ? `Something went wrong on ${pageName(route)}` : "Something else went wrong",
    hint: "Recorded for whoever fixes the app.",
    icon: "page",
  }
}

/* ── AI features ──────────────────────────────────────────────────────── */

const FEATURE_WORDS: Record<string, { label: string; unit: [string, string] }> = {
  "invoice-ocr": { label: "Reading invoices", unit: ["invoice page", "invoice pages"] },
  chat: { label: "Ask (chat)", unit: ["question", "questions"] },
  "ingredient-match-adjudicator": { label: "Matching invoice items", unit: ["item", "items"] },
  "mapping-proposals": { label: "Menu matching suggestions", unit: ["suggestion", "suggestions"] },
  "decision-verdict": { label: "Decision checks", unit: ["check", "checks"] },
  embedding: { label: "Search index", unit: ["update", "updates"] },
}

export function featureWords(code: string): { label: string; unit: [string, string] } {
  return FEATURE_WORDS[code] ?? { label: humanize(code), unit: ["call", "calls"] }
}
