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

// 2. Ask for each metric on its own.
const day = 86400000
const iso = (t) => new Date(t).toISOString().slice(0, 10)
const minDate = `${iso(Date.now() - 8 * day)}T00:00:00.000Z`
const maxDate = `${iso(Date.now() - 2 * day)}T23:59:59.999Z`
let quiet = false
let asked = 0
let missing = 0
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
  asked++
  if (res.status === 404) missing++
  if (!quiet || res.status !== 404) console.log(`${metric}${extra ? ` by ${extra}` : ""}: ${out}`)
  await new Promise((r) => setTimeout(r, 250))
  return res.status
}
const P = "enriched_till_report_"
if ((await ask(`${P}paid_in`)) !== 200) process.exit(1)
const heads = ["end", "ending", "close", "closing", "closed", "final", "actual", "counted", "count", "declared", "reported", "expected", "calculated", "current", "total", "net", "remaining", "actual_end", "actual_closing", "expected_end", "expected_closing", "expected_close", "actual_close", "reconciled", "cash"]
const tails = ["balance", "cash", "amount", "cash_balance"]
const ends = heads.flatMap((h) => tails.map((t) => `${h}_${t}`))
const gaps = ["difference", "diff", "balance_difference", "balance_diff", "cash_difference", "discrepancy", "balance_discrepancy", "cash_discrepancy", "variance", "balance_variance", "cash_variance", "over_under", "overage", "shortage", "overage_shortage", "cash_over_short", "short_over", "delta", "balance_delta", "balance", "expected", "actual", "leftover", "cash_tips", "cash_drop", "deposit", "cash_deposit", "no_sale"]
quiet = true
for (const k of new Set([...ends, ...gaps])) await ask(P + k)
for (const g of ["till_status", "till_open_time", "till_close_time", "till_opened_at", "till_closed_at", "till_start_time", "till_end_time", "till_session_id", "till_open_date", "till_close_date", "till_employee", "till_user", "till_closed_by", "till_opened_by", "till_device", "till_state"]) await ask(`${P}paid_in`, g)
console.log(`asked: ${asked}, not found: ${missing}`)
