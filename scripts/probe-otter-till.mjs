// Temporary: see .github/workflows/otter-till-probe.yml. Read-only. Prints names and statuses, never an amount.
const API = "https://api.tryotter.com"
const headers = {
  "Content-Type": "application/json",
  "application-name": "op-app-analytics",
  "application-version": "fddebf256f27323d4bb2dfe5e021eba83cdb8a41",
  Authorization: `Bearer ${process.env.OTTER_JWT}`,
}
const STORES = ["f8f941a6-9c18-49ed-896a-5b2213ba09a4", "8c836303-8d5d-4c32-b9d1-a1ca5325b191"]
const CASH = /till|drawer|cash|shift|register|reconcil|endofday|eod/i
const post = async (path, body) => {
  const r = await fetch(API + path, { method: "POST", headers, body: JSON.stringify(body), signal: AbortSignal.timeout(30000) })
  await new Promise((d) => setTimeout(d, 250))
  return { status: r.status, text: await r.text() }
}
const json = (t) => { try { return JSON.parse(t) } catch { return null } }
const errOf = (t) => (json(t)?.errors?.[0]?.message ?? json(t)?.message ?? "no message").slice(0, 200)

// 1. What the GraphQL endpoint says it can answer.
const T = "kind name ofType{kind name ofType{kind name ofType{kind name}}}"
const s = await post("/graphql", { query: `{__schema{queryType{name fields{name args{name type{${T}}} type{${T}}}} types{kind name fields{name type{${T}}} inputFields{name type{${T}}} enumValues{name}}}}` })
const schema = json(s.text)?.data?.__schema
const say = (t) => (t.kind === "NON_NULL" ? `${say(t.ofType)}!` : t.kind === "LIST" ? `[${say(t.ofType)}]` : t.name)
if (schema) {
  console.log(`graphql: ${schema.queryType.fields.length} questions, ${schema.types.length} types`)
  for (const f of schema.queryType.fields) if (CASH.test(f.name)) console.log(`QUERY ${f.name}(${f.args.map((a) => `${a.name}: ${say(a.type)}`).join(", ")}): ${say(f.type)}`)
  for (const t of schema.types) if (CASH.test(t.name) || t.fields?.some((f) => /till|drawer/i.test(f.name)))
    console.log(`TYPE ${t.name}: ${[...(t.fields ?? []), ...(t.inputFields ?? [])].map((f) => `${f.name}: ${say(f.type)}`).join(", ") || (t.enumValues ?? []).map((e) => e.name).join(", ")}`)
} else console.log(`graphql schema: HTTP ${s.status}, ${errOf(s.text)}`)

// 2. The report endpoint's siblings, asked for one known cash figure.
const iso = (d) => new Date(Date.now() - d * 86400000).toISOString().slice(0, 10)
const body = {
  columns: [{ type: "metric", key: "enriched_till_report_paid_in" }],
  groupBy: [{ key: "eod_date_with_timezone" }, { key: "store" }],
  sortBy: [{ type: "dimension", key: "eod_date_with_timezone", sortOrder: "DESC" }],
  filterSet: [{ filterType: "dateRangeFilter", minDate: `${iso(8)}T00:00:00.000Z`, maxDate: `${iso(2)}T23:59:59.999Z` }],
  scopeSet: [{ key: "store", values: STORES }],
  includeMetricsFilters: true, localTime: true, includeTotalRowCount: false, limit: 5, includeRawQueries: false,
}
for (const n of ["metrics_explorer", "cash_management", "cash_management_report", "till_report", "till_reports", "enriched_till_report", "enriched_till_report_replica", "tills", "till", "cash_drawer", "cash_report", "end_of_day", "eod_report", "shift_report"]) {
  const r = await post(`/analytics/table/${n}`, body)
  const row = json(r.text)?.rows?.[0]
  console.log(`table ${n}: HTTP ${r.status} ${r.status === 200 ? `columns: ${Array.isArray(row) ? row.map((c) => c.key).join(", ") : "none"}` : errOf(r.text)}`)
}

// 3. Pages that would list the report's own fields.
for (const p of ["/analytics/metrics", "/analytics/dimensions", "/analytics/datasets", "/analytics/metadata", "/analytics/schema", "/analytics/table/metrics_explorer/metadata", "/analytics/reports", "/analytics/table"]) {
  const r = await fetch(API + p, { headers, signal: AbortSignal.timeout(30000) })
  const t = await r.text()
  const names = [...new Set(t.match(/[a-z_]*(?:till|drawer)[a-z_]*/g) ?? [])].slice(0, 60)
  console.log(`GET ${p}: HTTP ${r.status}, till names: ${names.join(", ") || "none"}`)
}
