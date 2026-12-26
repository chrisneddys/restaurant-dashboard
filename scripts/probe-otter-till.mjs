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
quiet = true
// Same family as start_balance: who said it, then end or close, then balance.
const said = ["actual", "expected", "reported", "counted", "declared", "calculated", "entered", "final", "cash", "drawer", "till", "computed", "theoretical", "system", "real", "manual", "adjusted"]
const when = ["end", "ending", "close", "closing", "drawer", "till"]
const keys = [
  ...said.flatMap((x) => when.map((w) => `${x}_${w}_balance`)),
  ...["entered", "drawer", "till", "computed", "stop", "finish", "finished", "last", "theoretical", "adjusted", "leftover", "over_short", "unreconciled", "reconcile", "reconciliation", "measured", "verified", "submitted", "confirmed", "physical", "on_hand"].map((x) => `${x}_balance`),
  ...["balance_end", "balance_close", "balance_actual", "balance_expected", "balance_over_short", "end_balance_difference", "end_balance_diff", "expected_actual_difference", "actual_expected_difference", "difference_amount", "expected_difference", "cash_over", "cash_short", "over", "short", "cash_on_hand", "cash_in_drawer", "cash_counted", "cash_total", "cash_payments", "cash_collected", "net_sales", "gross_sales", "tips", "total_sales", "payouts", "pay_in", "pay_out", "count"],
]
for (const k of new Set(keys)) await ask(P + k)
// Or it may be a detail of the drawer, asked for the way till_name is.
for (const g of ["start_balance", "end_balance", "ending_balance", "actual_balance", "expected_balance", "closing_balance", "close_balance", "difference", "end_time", "start_time", "ended_at", "started_at", "closed_at", "opened_at", "till_number", "till_type", "till_report_id", "till_session", "till", "status"]) await ask(`${P}paid_in`, g)
// Or without "enriched".
for (const k of ["start_balance", "end_balance", "ending_balance", "actual_balance", "expected_balance", "closing_balance", "close_balance", "difference", "paid_in"]) for (const pre of ["till_report_", "till_", "pos_till_report_", "cash_management_"]) await ask(pre + k)
console.log(`asked: ${asked}, not found: ${missing}`)
