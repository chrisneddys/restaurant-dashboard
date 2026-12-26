// Temporary: see .github/workflows/otter-till-probe.yml. Prints no amounts.
const METRICS = "https://api.tryotter.com/analytics/table/metrics_explorer"
const APP = "https://manager.tryotter.com/"
const STORES = ["f8f941a6-9c18-49ed-896a-5b2213ba09a4", "8c836303-8d5d-4c32-b9d1-a1ca5325b191"]
const headers = {
  "Content-Type": "application/json",
  "application-name": "op-app-analytics",
  "application-version": "fddebf256f27323d4bb2dfe5e021eba83cdb8a41",
  Authorization: `Bearer ${process.env.OTTER_JWT}`,
}

// 1. Field names in the web app's own public scripts. No login is sent.
const names = new Set()
const seen = new Set()
const queue = [APP]
while (queue.length && seen.size < 400) {
  const batch = queue.splice(0, 10).filter((u) => !seen.has(u))
  batch.forEach((u) => seen.add(u))
  const texts = await Promise.all(
    batch.map((u) => fetch(u, { signal: AbortSignal.timeout(20000) }).then((r) => (r.ok ? r.text() : "")).catch(() => "")),
  )
  texts.forEach((t, i) => {
    for (const m of t.matchAll(/[a-z0-9_]*(?:till|drawer)_[a-z0-9_]+/g)) names.add(m[0])
    for (const m of t.matchAll(/["'(=]([^"'()\s=]+\.js)["')\s>]/g)) {
      try {
        const u = new URL(m[1], batch[i])
        if (u.hostname.endsWith(".tryotter.com") && !seen.has(u.href)) queue.push(u.href)
      } catch {}
    }
  })
}
console.log(`scripts read: ${seen.size}`)
console.log("names found:", [...names].sort().join(", ") || "none")

// 2. Ask for each metric on its own.
const day = 86400000
const iso = (t) => new Date(t).toISOString().slice(0, 10)
const minDate = `${iso(Date.now() - 8 * day)}T00:00:00.000Z`
const maxDate = `${iso(Date.now() - 2 * day)}T23:59:59.999Z`
async function ask(metric, extra) {
  const res = await fetch(METRICS, {
    method: "POST",
    headers,
    signal: AbortSignal.timeout(30000),
    body: JSON.stringify({
      columns: [{ type: "metric", key: metric }],
      groupBy: [{ key: "eod_date_with_timezone" }, { key: "store" }, ...(extra ? [{ key: extra }] : [])],
      sortBy: [{ type: "dimension", key: "eod_date_with_timezone", sortOrder: "DESC" }],
      filterSet: [{ filterType: "dateRangeFilter", minDate, maxDate }],
      scopeSet: [{ key: "store", values: STORES }],
      includeMetricsFilters: true,
      localTime: true,
      includeTotalRowCount: false,
      limit: 500,
      includeRawQueries: false,
    }),
  })
  const text = await res.text()
  let out = `HTTP ${res.status}`
  if (res.ok) {
    const rows = JSON.parse(text).rows ?? []
    out += `, ${rows.length} rows, ${rows.filter((r) => r.some((c) => c.key === metric && c.value != null)).length} filled`
  } else out += `, ${text.slice(0, 160).replace(/\s+/g, " ")}`
  console.log(`${metric}${extra ? ` by ${extra}` : ""}: ${out}`)
  await new Promise((r) => setTimeout(r, 400))
  return res.status
}
const P = "enriched_till_report_"
if ((await ask(`${P}paid_in`)) !== 200) process.exit(1)
await ask(`${P}not_a_real_field`)
const guesses = ["starting_balance", "start_balance", "starting_cash", "opening_balance", "start", "expected_balance", "expected_cash", "ending_balance", "end_balance", "actual_balance", "closing_balance", "difference", "over_short", "sales", "cash_sales", "refunds", "cash_refunds"].map((s) => P + s)
const fromApp = [...names].filter((n) => n.includes("till_report")).slice(0, 40)
for (const k of new Set([...fromApp, ...guesses])) if (k !== `${P}paid_in`) await ask(k)
for (const g of ["till_id", "till_name", "drawer_id", "drawer_name", `${P}drawer_name`, `${P}till_id`]) await ask(`${P}paid_in`, g)
