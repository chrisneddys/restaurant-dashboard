// Generates the README art in .github/assets/ (light + dark) from Counter's
// tokens, hex-converted from src/styles/counter.css.
//
//   node scripts/readme-art/gen.mjs            # writes .github/assets/
//   node scripts/readme-art/gen.mjs <outDir>   # writes somewhere else
//
// Every SVG is self-contained: system font stacks, no external files, CSS
// keyframes only, and a prefers-reduced-motion block that stops them. The
// architecture drawings name real files and services; when one changes, edit
// the lists below, regenerate, and run `npm run readme:check`.
import { writeFileSync, mkdirSync } from "node:fs"
import { join } from "node:path"

const out = process.argv[2] ?? ".github/assets"
mkdirSync(out, { recursive: true })

const P = {
  light: {
    surface: "#fcf9f7", paper: "#f6f2ee", chrome: "#f1ebe7", sunk: "#ece5e1",
    line: "#e1dbd7", lineStrong: "#cdc4be", ink: "#251d1a", ink2: "#615955", ink3: "#706965",
    accent: "#be2323", accentWash: "#ffe6e3", signal: "#f4af2d", signalWash: "#ffeed1",
    signalInk: "#734701", good: "#156b47", goodWash: "#e2f6ea", sync: "#4f3b71", tv: "#3b638c",
    crew: "#d19853",
  },
  dark: {
    surface: "#1d1a18", paper: "#161311", chrome: "#110d0b", sunk: "#0c0806",
    line: "#2c2825", lineStrong: "#48413c", ink: "#ede6e1", ink2: "#b1a9a4", ink3: "#958d89",
    accent: "#fe5b52", accentWash: "#3a1d1a", signal: "#fbb841", signalWash: "#2f2207",
    signalInk: "#ebc487", good: "#62c192", goodWash: "#12241a", sync: "#816ca6", tv: "#7499bf",
    crew: "#ebb678",
  },
}

const DISPLAY = `'Bricolage Grotesque','Helvetica Neue',Helvetica,Arial,sans-serif`
const SANS = `'DM Sans',-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif`
const MONO = `'JetBrains Mono',ui-monospace,SFMono-Regular,Menlo,Consolas,monospace`

const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
const min = (s) => s.replace(/\n\s+/g, "\n").replace(/\n+/g, "\n").trim() + "\n"

/* ── Hero ──────────────────────────────────────────────────────────────── */
function hero(c) {
  const W = 1280, H = 400
  // Chart card geometry
  const cx = 760, cy = 64, cw = 456, ch = 272
  const px = cx + 28, pw = cw - 56, py = cy + 92, ph = 128
  // Seven actual days, then seven forecast days (illustrative shape, no figures).
  const actual = [0.42, 0.55, 0.5, 0.62, 0.8, 0.95, 0.78]
  const fc = [0.78, 0.6, 0.66, 0.64, 0.74, 0.9, 1.0, 0.84]
  const step = pw / 14
  const X = (i) => px + i * step
  const Y = (v) => py + ph - v * ph
  const smooth = (pts) => {
    let d = `M${pts[0][0].toFixed(1)},${pts[0][1].toFixed(1)}`
    for (let i = 1; i < pts.length; i++) {
      const [x0, y0] = pts[i - 1], [x1, y1] = pts[i]
      const mx = (x0 + x1) / 2
      d += ` C${mx.toFixed(1)},${y0.toFixed(1)} ${mx.toFixed(1)},${y1.toFixed(1)} ${x1.toFixed(1)},${y1.toFixed(1)}`
    }
    return d
  }
  const aPts = actual.map((v, i) => [X(i), Y(v)])
  const fPts = fc.map((v, i) => [X(i + 6), Y(v)])
  const hi = fc.map((v, i) => [X(i + 6), Y(Math.min(1.08, v + 0.06 + i * 0.012))])
  const lo = fc.map((v, i) => [X(i + 6), Y(Math.max(0, v - 0.06 - i * 0.012))])
  const band = smooth(hi) + " L" + smooth([...lo].reverse()).slice(1) + " Z"
  const days = ["M", "T", "W", "T", "F", "S", "S", "M", "T", "W", "T", "F", "S", "S"]
  const last = aPts[aPts.length - 1]
  const gridY = [0, 0.5, 1].map((v) => Y(v))

  return min(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-labelledby="t d">
<title id="t">Restaurant Dashboard</title>
<desc id="d">Wordmark for Restaurant Dashboard, the multi-store analytics app in production at Chris N Eddy's, Los Angeles, beside a revenue chart whose line draws itself and runs into a shaded forecast band.</desc>
<style>
.cap{font:500 13px ${MONO};letter-spacing:.14em;fill:${c.ink3};text-transform:uppercase}
.mark{font:800 64px ${DISPLAY};letter-spacing:-.035em;fill:${c.ink}}
.sub{font:400 19px ${SANS};fill:${c.ink2}}
.tag{font:500 11.5px ${MONO};letter-spacing:.1em;fill:${c.ink2}}
.lede{font:400 14px ${SANS};fill:${c.ink2}}
.ax{font:500 11px ${MONO};letter-spacing:.08em;fill:${c.ink3}}
.kv{font:600 30px ${SANS};font-variant-numeric:tabular-nums lining-nums;fill:${c.ink}}
.line{fill:none;stroke:${c.accent};stroke-width:3;stroke-linecap:round;stroke-linejoin:round;stroke-dasharray:420;stroke-dashoffset:420;animation:draw 7s cubic-bezier(.4,0,.2,1) infinite}
.fc{fill:none;stroke:${c.ink3};stroke-width:2;stroke-dasharray:4 5;opacity:0;animation:show 7s ease infinite}
.band{fill:${c.signal};opacity:0;animation:band 7s ease infinite}
.dot{fill:${c.accent};opacity:0;animation:dot 7s ease infinite}
.ring{fill:none;stroke:${c.accent};stroke-width:2;opacity:0;transform-box:fill-box;transform-origin:center;animation:ring 7s ease-out infinite}
@keyframes draw{0%{stroke-dashoffset:420;opacity:1}38%,88%{stroke-dashoffset:0;opacity:1}100%{stroke-dashoffset:0;opacity:0}}
@keyframes show{0%,36%{opacity:0}48%,88%{opacity:1}100%{opacity:0}}
@keyframes band{0%,36%{opacity:0}50%,88%{opacity:.26}100%{opacity:0}}
@keyframes dot{0%,34%{opacity:0}40%,88%{opacity:1}100%{opacity:0}}
@keyframes ring{0%,40%{opacity:0;transform:scale(.6)}46%{opacity:.7}70%,100%{opacity:0;transform:scale(2.6)}}
@media (prefers-reduced-motion:reduce){.line,.fc,.band,.dot,.ring{animation:none}.line{stroke-dashoffset:0}.fc,.dot{opacity:1}.band{opacity:.26}.ring{opacity:0}}
</style>
<rect width="${W}" height="${H}" rx="16" fill="${c.paper}"/>
<rect x=".5" y=".5" width="${W - 1}" height="${H - 1}" rx="15.5" fill="none" stroke="${c.line}"/>
<rect x="64" y="96" width="28" height="3" rx="1.5" fill="${c.accent}"/>
<text class="cap" x="104" y="102">Chris N Eddy's · Los Angeles</text>
<text class="mark" x="60" y="176">Restaurant</text>
<text class="mark" x="60" y="242">Dashboard</text>
<text class="sub" x="64" y="290">Sales, costs, labor and forecasts for every store,</text>
<text class="sub" x="64" y="316">reconciled in one place: desk, phone and the TVs.</text>
<text class="tag" x="64" y="352">NEXT.JS 16 · REACT 19 · PRISMA 7 · POSTGRES · PYTHON ML</text>
<rect x="${cx}" y="${cy}" width="${cw}" height="${ch}" rx="8" fill="${c.surface}" stroke="${c.line}"/>
<text class="cap" x="${cx + 28}" y="${cy + 40}">Net sales</text>
<line x1="${cx + cw - 212}" x2="${cx + cw - 194}" y1="${cy + 36}" y2="${cy + 36}" stroke="${c.accent}" stroke-width="3" stroke-linecap="round"/>
<text class="ax" x="${cx + cw - 188}" y="${cy + 40}">ACTUAL</text>
<line x1="${cx + cw - 118}" x2="${cx + cw - 100}" y1="${cy + 36}" y2="${cy + 36}" stroke="${c.ink3}" stroke-width="2" stroke-dasharray="4 4"/>
<text class="ax" x="${cx + cw - 94}" y="${cy + 40}">FORECAST</text>
<text class="lede" x="${cx + 28}" y="${cy + 66}">Last seven days, and the next seven</text>
${gridY.map((y) => `<line x1="${px}" x2="${px + pw}" y1="${y.toFixed(1)}" y2="${y.toFixed(1)}" stroke="${c.line}" stroke-dasharray="2 4"/>`).join("\n")}
<line x1="${X(6).toFixed(1)}" x2="${X(6).toFixed(1)}" y1="${py - 6}" y2="${py + ph}" stroke="${c.lineStrong}"/>
<text class="ax" x="${(X(6) + 6).toFixed(1)}" y="${py - 2}">TODAY</text>
<path class="band" d="${band}"/>
<path class="fc" d="${smooth(fPts)}"/>
<path class="line" pathLength="420" d="${smooth(aPts)}"/>
<circle class="ring" cx="${last[0].toFixed(1)}" cy="${last[1].toFixed(1)}" r="6"/>
<circle class="dot" cx="${last[0].toFixed(1)}" cy="${last[1].toFixed(1)}" r="4.5"/>
${days.map((d, i) => `<text class="ax" x="${(X(i) + step / 2 - step / 2).toFixed(1)}" y="${py + ph + 24}" text-anchor="middle">${d}</text>`).join("\n")}
<text class="ax" x="${cx + 28}" y="${cy + ch - 14}">P10–P90 BAND · NIGHTLY XGBOOST FORECAST</text>
</svg>`)
}

/* ── Shared drawing helpers for the architecture and stack art ─────────── */
// Drawn at 1040 wide: GitHub shows a README image at ~880px, so 14px here is
// ~12px on screen. Nothing below is smaller than 14px.

const svgOpen = (W, H, title, desc) => `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-labelledby="t d">
<title id="t">${esc(title)}</title>
<desc id="d">${esc(desc)}</desc>`

const baseCss = (c) => `
.hd{font:500 14px ${MONO};letter-spacing:.14em;fill:${c.ink3}}
.cap{font:500 14px ${MONO};letter-spacing:.1em;fill:${c.ink3}}
.nm{font:600 16.5px ${SANS};fill:${c.ink}}
.ds{font:400 14.5px ${SANS};fill:${c.ink2}}
.mono{font:500 14px ${MONO};fill:${c.ink2}}
.lbl{font:500 14px ${MONO};fill:${c.ink3}}
.big{font:800 30px ${DISPLAY};letter-spacing:-.02em;fill:${c.ink}}
.ar{fill:none;stroke:${c.lineStrong};stroke-width:1.75;stroke-linecap:round;stroke-linejoin:round}
.ar.k{stroke:${c.ink3}}
.pk{opacity:0;animation:pk 7.5s cubic-bezier(.45,0,.55,1) infinite}
@keyframes pk{0%{offset-distance:0%;opacity:0}6%{opacity:1}44%{opacity:1}50%,100%{offset-distance:100%;opacity:0}}
@media (prefers-reduced-motion:reduce){.pk{animation:none;opacity:0}}`

const defs = (c) => `<defs>
<marker id="ah" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M1,1.5 L8.5,5 L1,8.5 z" fill="${c.lineStrong}"/></marker>
<marker id="ak" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M1,1.5 L8.5,5 L1,8.5 z" fill="${c.ink3}"/></marker>
</defs>`

const frame = (c, W, H) =>
  `<rect width="${W}" height="${H}" rx="16" fill="${c.paper}"/><rect x=".5" y=".5" width="${W - 1}" height="${H - 1}" rx="15.5" fill="none" stroke="${c.line}"/>`

const rect = (x, y, w, h, fill, stroke, rx = 8, extra = "") =>
  `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${rx}" fill="${fill}" stroke="${stroke}"${extra}/>`

/** A box with a name and description lines. `cap` is an optional mono caption above the name. */
function node(c, x, y, w, h, { name, lines = [], cap, mono = [], tint, stroke }) {
  let s = rect(x, y, w, h, c.surface, stroke ?? c.line)
  if (tint) s += `<rect x="${x}" y="${y + 14}" width="3" height="${h - 28}" rx="1.5" fill="${tint}"/>`
  let ty = y + 27
  if (cap) { s += `<text class="cap" x="${x + 16}" y="${ty}">${esc(cap)}</text>`; ty += 24 }
  s += `<text class="nm" x="${x + 16}" y="${ty}">${esc(name)}</text>`
  ty += 22
  for (const m of mono) { s += `<text class="mono" x="${x + 16}" y="${ty}">${esc(m)}</text>`; ty += 21 }
  for (const l of lines) { s += `<text class="ds" x="${x + 16}" y="${ty}">${esc(l)}</text>`; ty += 21 }
  return s
}

const arrow = (d, strong = false, both = false) =>
  `<path class="ar${strong ? " k" : ""}" d="${d}" marker-end="url(#${strong ? "ak" : "ah"})"${both ? ` marker-start="url(#${strong ? "ak" : "ah"})"` : ""}/>`

/** A dot that travels along `d`. CSS offset-path, so reduced motion can stop it. */
const packet = (c, d, delay, color = c.accent) =>
  `<circle class="pk" r="4.5" fill="${color}" style="offset-path:path('${d}');offset-rotate:0deg;animation-delay:${delay}s"/>`

const curveH = (x0, y0, x1, y1) => { const m = (x0 + x1) / 2; return `M${x0},${y0} C${m},${y0} ${m},${y1} ${x1},${y1}` }
const curveV = (x0, y0, x1, y1) => { const m = (y0 + y1) / 2; return `M${x0},${y0} C${x0},${m} ${x1},${m} ${x1},${y1}` }

/* ── Architecture 1: the request path ────────────────────────────────────
 * Sources of truth for every box and arrow:
 *   clients        src/app/dashboard/(counter), src/app/(mobile)/m,
 *                  src/app/checks/[code], src/app/tv, tizen-app/README.md
 *   proxy          src/proxy.ts (next-auth withAuth, phone redirect, legacy map)
 *   pages          src/lib/counter/adapters/* (get*SectionPromises, accountId)
 *   route handlers src/app/api/{chat,ask,invoices,tv,screens,checks,cron}
 *   CRON_SECRET    src/lib/cron-auth.ts, src/lib/rate-limit.ts
 *   data           src/lib/prisma.ts (PrismaPg), prisma/schema.prisma
 *                  (vector, pg_trgm), src/lib/cache/redis.ts, src/lib/blob.ts
 *   outside        src/lib/counter/connections.ts, src/lib/usage/service-list.ts,
 *                  src/lib/screens/push.ts, src/app/api/chat/route.ts (@ai-sdk/openai),
 *                  src/lib/gemini-invoice.ts, src/lib/checks/email.ts, src/lib/shop/client.ts
 */
function runtime(c) {
  const W = 1040, H = 700
  const cx = [32, 202, 372, 542], cw = 158, cy = 74, ch = 84
  const clients = [
    ["Desk browser", "/dashboard"],
    ["Phone", "/m"],
    ["Crew checks", "/checks/<code>"],
    ["TV boards", "Tizen · /tv"],
  ]
  const vx = 32, vy = 200, vw = 668, vh = 320
  const px = 52, py = 220, pw = 628, ph = 62
  const bx1 = 52, bx2 = 376, by = 306, bw = 304, bh = 160
  const dy = 584, dh = 96, dw = 212, dx = [32, 260, 488]
  const ox = 744, ow = 264
  const outs = [
    { y: 74, h: 84, name: "Pusher", lines: ["pings a TV the moment", "its pictures change"], tint: c.tv },
    { y: 268, h: 96, name: "OpenAI", lines: ["Ask (AI SDK 6), voice notes,", "embeddings, invoice reads"] },
    { y: 380, h: 76, name: "Google Gemini", lines: ["invoice backup read"] },
    { y: 472, h: 76, name: "Resend", lines: ["missed checks, invites"] },
    { y: 564, h: 96, name: "Shop site", lines: ["orders and refunds", "over a signed API"] },
  ]

  let s = ""
  s += `<text class="hd" x="32" y="52">CLIENTS</text><text class="hd" x="${ox}" y="52">OUTSIDE SERVICES</text>`
  // Vercel container
  s += rect(vx, vy, vw, vh, c.chrome, c.lineStrong, 12)
  s += `<rect x="${vx + 20}" y="${vy + vh - 26}" width="22" height="3" rx="1.5" fill="${c.accent}"/>`
  s += `<text class="hd" x="${vx + 52}" y="${vy + vh - 20}">VERCEL · NEXT.JS 16 APP ROUTER ON NODE</text>`
  // Packets go here, under every box, so they only show on the arrows.
  s += "<!--PK-->"
  // Clients and their requests
  clients.forEach(([n, m], i) => {
    s += node(c, cx[i], cy, cw, ch, { name: n, mono: [m], tint: i === 3 ? c.tv : i === 2 ? c.crew : undefined })
    s += arrow(`M${cx[i] + cw / 2},${cy + ch} V${py - 2}`, true)
  })
  s += `<text class="lbl" x="${cx[0] + cw / 2 + 10}" y="${cy + ch + 34}">HTTPS</text>`
  // proxy
  s += rect(px, py, pw, ph, c.surface, c.ink3)
  s += `<text class="nm" x="${px + 16}" y="${py + 26}" style="font-family:${MONO};font-size:15px">src/proxy.ts</text>`
  s += `<text class="ds" x="${px + 16}" y="${py + 48}">NextAuth session check · phones sent to /m · old paths redirected</text>`
  s += arrow(`M${bx1 + bw / 2},${py + ph} V${by - 2}`, true)
  s += arrow(`M${bx2 + bw / 2},${py + ph} V${by - 2}`, true)
  // Pages + route handlers
  s += node(c, bx1, by, bw, bh, { cap: "SERVER COMPONENTS", name: "Pages", lines: ["one adapter per route, in", "src/lib/counter/adapters/", "streams one promise per section", "every query scoped by accountId"] })
  s += node(c, bx2, by, bw, bh, { cap: "/api", name: "Route handlers", lines: ["Ask: streamed chat, voice notes", "invoices, TV content, store checks", "/api/cron/* need CRON_SECRET"] })
  // Data
  s += `<text class="hd" x="32" y="${dy - 22}">DATA</text>`
  const data = [
    ["Neon Postgres", ["Prisma 7 · adapter-pg", "pgvector · pg_trgm"], "Prisma"],
    ["Upstash Redis", ["cache · rate limits", "TV check-ins"], "REST"],
    ["Cloudflare R2", ["photos · TV pictures", "invoice PDFs · backups"], "S3 API"],
  ]
  data.forEach(([n, l, via], i) => {
    s += node(c, dx[i], dy, dw, dh, { name: n, lines: l, stroke: i === 0 ? c.ink3 : c.line })
    const ax = dx[i] + dw / 2
    s += arrow(`M${ax},${vy + vh} V${dy - 2}`, true, true)
    s += `<text class="lbl" x="${ax + 12}" y="${vy + vh + 38}">${via}</text>`
  })
  // Outside services, fed by the route handlers
  outs.forEach((o, i) => { s += node(c, ox, o.y, ow, o.h, o) })
  s += arrow(`M${vx + vw},${py + 20} C${ox + 60},${py + 20} ${ox + 132},${py - 10} ${ox + 132},${outs[0].y + outs[0].h + 2}`)
  s += arrow(`M${ox},${outs[0].y + outs[0].h / 2} H${cx[3] + cw + 2}`)
  const starts = [by + 30, by + 66, by + 104, by + 140]
  outs.slice(1).forEach((o, i) => {
    s += arrow(curveH(bx2 + bw, starts[i], ox - 2, o.y + o.h / 2))
  })
  // Packets: a desk request reaching Postgres, a TV check-in reaching Redis,
  // and a change ping going out to a TV through Pusher.
  const pDesk = `M${cx[0] + cw / 2},${cy + ch} V${py + ph / 2} H${bx1 + bw / 2} V${vy + vh} H${dx[0] + dw / 2} V${dy}`
  const pTv = `M${cx[3] + cw / 2},${cy + ch} V${py + ph / 2} H${bx2 + bw / 2} V${vy + vh} H${dx[1] + dw / 2} V${dy}`
  const pPush = `M${vx + vw},${py + 20} C${ox + 60},${py + 20} ${ox + 132},${py - 10} ${ox + 132},${outs[0].y + outs[0].h} V${outs[0].y + outs[0].h / 2} H${cx[3] + cw}`
  s = s.replace("<!--PK-->", packet(c, pDesk, 0) + packet(c, pTv, -2.5, c.tv) + packet(c, pPush, -5, c.tv))

  return min(`${svgOpen(W, H, "Restaurant Dashboard: how a request is served",
    "Four kinds of client, the desk browser at /dashboard, the phone at /m, crew checklists at /checks/<code> and the TV menu boards (a Samsung Tizen app or /tv), send HTTPS requests to Vercel. There src/proxy.ts checks the NextAuth session, sends phones to /m and redirects old paths. Pages are React server components: each route has one adapter in src/lib/counter/adapters that streams one promise per section, with every query scoped by accountId. Route handlers under /api serve Ask, invoices, TV content, store checks and the CRON_SECRET-signed cron routes. Both read and write Neon Postgres through Prisma 7, Upstash Redis for cache, rate limits and TV check-ins, and Cloudflare R2 for photos, TV pictures, invoice PDFs and backups. Route handlers call OpenAI, Google Gemini, Resend and the shop site; Pusher pings a TV when its pictures change.")}
<style>${baseCss(c)}</style>
${defs(c)}
${frame(c, W, H)}
${s}
</svg>`)
}

/* ── Architecture 2: the background pipeline ─────────────────────────────
 * Sources of truth:
 *   22 schedules   .github/workflows/*.yml with a `cron:` line; docs/README.md
 *   sync-ticker    .github/workflows/sync-ticker.yml
 *   backup         .github/workflows/db-backup.yml, .github/scripts/db-backup.sh
 *   sync scripts   otter-*.yml, harri-*.yml, cogs-sweep.yml, otter-hourly-sync.yml
 *                  (scripts/sync, scripts/cron, scripts/backfill)
 *   python         ml-nightly.yml, external-signals-sync.yml, ml-operator-gate-check.yml,
 *                  ml/run_nightly.py (INSERT INTO "Forecast*"), ml/anomaly/,
 *                  ml/external_signal_sync.py (PredictHQ, Open-Meteo)
 *   cron calls     checks-cron.yml, invoices-sync.yml, retention.yml, staleness-check.yml,
 *                  db-snapshot.yml, r2-snapshot.yml (.github/scripts/curl-cron-json.sh)
 *   invoices       src/app/api/invoices/sync/route.ts → src/lib/microsoft-graph.ts,
 *                  src/lib/gemini-invoice.ts (PRIMARY_MODEL gpt-4.1-mini,
 *                  FALLBACK_MODEL gemini-2.5-flash)
 */
function pipeline(c) {
  const W = 1040, H = 820
  const lx = 32, lw = 180
  const gx = 252, gy = 64, gw = 492, gh = 468
  const ix = 268, iw = 460
  const rx = 812, rw = 196
  const lanes = {
    backup: { y: 140, h: 64 },
    sync: { y: 220, h: 104 },
    ml: { y: 340, h: 104 },
    cron: { y: 460, h: 56 },
  }
  const L = lanes
  let s = ""
  s += `<text class="hd" x="${lx}" y="52">SOURCES</text><text class="hd" x="${rx}" y="52">STORED IN</text>`
  // GitHub Actions container
  s += rect(gx, gy, gw, gh, c.chrome, c.lineStrong, 12)
  s += `<rect x="${gx + 16}" y="${gy + 26}" width="22" height="3" rx="1.5" fill="${c.sync}"/>`
  s += `<text class="hd" x="${gx + 48}" y="${gy + 32}">GITHUB ACTIONS · 22 SCHEDULES</text>`
  s += `<text class="ds" x="${gx + 16}" y="${gy + 58}">sync-ticker.yml dispatches the time-sensitive jobs</text>`
  s += "<!--PK-->"
  const lane = (k, cap, name, lines) => {
    const { y, h } = L[k]
    let t = rect(ix, y, iw, h, c.surface, c.line)
    t += `<text class="cap" x="${ix + 16}" y="${y + 26}">${esc(cap)}</text>`
    t += `<text class="nm" x="${ix + 140}" y="${y + 26}">${esc(name)}</text>`
    lines.forEach((l, i) => { t += `<text class="ds" x="${ix + 140}" y="${y + 49 + i * 21}">${esc(l)}</text>` })
    return t
  }
  s += lane("backup", "BASH", "pg_dump", [])
  s += `<text class="ds" x="${ix + 228}" y="${L.backup.y + 26}">nightly, newest 30 kept</text>`
  s += lane("sync", "NODE · TSX", "Sync scripts", ["scripts/sync and scripts/cron:", "Otter, Harri, COGS sweep, usage roll-up"])
  s += lane("ml", "PYTHON 3.12", "ml/ nightly", ["XGBoost forecasts, P10–P90 bands", "anomaly flags, a daily validation gate"])
  s += lane("cron", "CURL", "Cron calls", [])
  s += `<text class="ds" x="${ix + 236}" y="${L.cron.y + 26}">signed with CRON_SECRET</text>`
  // Sources on the left
  const src = [
    ["Otter", "sales, orders, menu", 222, "sync"],
    ["Harri", "labor hours, roster", 290, "sync"],
    ["PredictHQ", "local events", 360, "ml"],
    ["Open-Meteo", "weather", 428, "ml"],
  ]
  src.forEach(([n, d, y, k], i) => {
    s += node(c, lx, y, lw, 60, { name: n, lines: [d] })
    const ty = L[k].y + (i % 2 === 0 ? 34 : 70)
    s += arrow(curveH(lx + lw, y + 30, ix - 2, ty))
  })
  // Stored in (right)
  s += node(c, rx, L.backup.y, rw, L.backup.h, { name: "Cloudflare R2", lines: ["nightly backups"] })
  const pgy = L.sync.y, pgh = L.ml.y + L.ml.h - L.sync.y
  s += rect(rx, pgy, rw, pgh, c.surface, c.ink3)
  s += `<rect x="${rx + 16}" y="${pgy + 22}" width="22" height="3" rx="1.5" fill="${c.accent}"/>`
  s += `<text class="cap" x="${rx + 46}" y="${pgy + 28}">NEON</text>`
  s += `<text class="big" x="${rx + 16}" y="${pgy + 66}">Postgres</text>`
  ;["Prisma 7 · pgvector", "sales, labor, invoices,", "forecasts, anomalies", "", "pages read only", "these rows"].forEach((l, i) => {
    if (l) s += `<text class="ds" x="${rx + 16}" y="${pgy + 96 + i * 21}">${esc(l)}</text>`
  })
  s += arrow(`M${ix + iw},${L.backup.y + 32} H${rx - 2}`, true)
  s += arrow(`M${ix + iw},${L.sync.y + 52} H${rx - 2}`, true)
  s += `<text class="lbl" x="${ix + iw + 10}" y="${L.sync.y + 44}">rows</text>`
  s += arrow(`M${ix + iw},${L.ml.y + 36} H${rx - 2}`, true)
  s += arrow(`M${rx},${L.ml.y + 72} H${ix + iw + 2}`)
  s += `<text class="lbl" x="${ix + iw + 10}" y="${L.ml.y + 28}">rows</text>`
  s += `<text class="lbl" x="${ix + iw + 10}" y="${L.ml.y + 94}">history</text>`
  // Vercel and the invoice reader
  const vy = 576, vh = 84, vx = gx, vw = gw
  s += node(c, vx, vy, vw, vh, { cap: "VERCEL", name: "Route handlers", mono: ["/api/cron/* · /api/invoices/sync"], stroke: c.ink3 })
  s += arrow(`M${ix + iw / 2},${L.cron.y + L.cron.h} V${vy - 2}`, true)
  s += `<text class="lbl" x="${ix + iw / 2 + 12}" y="${vy - 16}">HTTPS</text>`
  s += node(c, lx, vy + 12, lw, 60, { name: "Microsoft 365", lines: ["invoice mailbox"] })
  s += arrow(`M${lx + lw},${vy + 42} H${vx - 2}`)
  s += arrow(`M${vx + vw},${vy + 30} H${rx + rw / 2 - 14} Q${rx + rw / 2},${vy + 30} ${rx + rw / 2},${vy + 16} V${pgy + pgh + 2}`, true)
  s += `<text class="lbl" x="${rx + rw / 2 + 12}" y="${vy - 16}">rows</text>`
  const ay = 712, ah = 84, aw = (vw - 16) / 2
  s += node(c, vx, ay, aw, ah, { name: "OpenAI", lines: ["gpt-4.1-mini reads", "each invoice first"] })
  s += node(c, vx + aw + 16, ay, aw, ah, { name: "Google Gemini", lines: ["2.5 Flash: the backup", "and second read"] })
  s += arrow(`M${vx + aw / 2},${vy + vh} V${ay - 2}`)
  s += arrow(`M${vx + aw + 16 + aw / 2},${vy + vh} V${ay - 2}`)
  // Packets: an Otter sync landing in Postgres, the nightly forecast written
  // back, and an invoice email going through the reader.
  const pSync = `${curveH(lx + lw, 252, ix, L.sync.y + 34)} H${rx}`
  const pMl = `M${ix + iw / 2},${L.ml.y + 36} H${rx}`
  const pInv = `M${lx + lw},${vy + 42} H${vx + aw / 2} V${ay}`
  s = s.replace("<!--PK-->", packet(c, pSync, 0) + packet(c, pMl, -2.5, c.signal) + packet(c, pInv, -5))

  return min(`${svgOpen(W, H, "Restaurant Dashboard: the background pipeline",
    "GitHub Actions runs 22 scheduled workflows, kept on time by sync-ticker.yml. A bash job takes a nightly pg_dump to Cloudflare R2 and keeps the newest 30. Node sync scripts pull Otter sales and Harri labor, and run the COGS sweep and usage roll-up, writing rows to Neon Postgres. The nightly Python pipeline in ml/ pulls PredictHQ events and Open-Meteo weather, reads history from Postgres and writes back XGBoost forecasts with P10–P90 bands and anomaly flags, then runs a daily validation gate. Other workflows call the app's route handlers on Vercel with curl, signed with CRON_SECRET; the invoice sync reads the Microsoft 365 mailbox, has OpenAI gpt-4.1-mini read each invoice with Gemini 2.5 Flash as backup and second read, and writes the rows to Postgres. Pages only read those rows.")}
<style>${baseCss(c)}</style>
${defs(c)}
${frame(c, W, H)}
${s}
</svg>`)
}

/* ── Technology stack ────────────────────────────────────────────────────
 * Versions: package.json (major only), ml/requirements.txt, ci.yml (Node 24,
 * Python 3.12). `npm run readme:check` compares the README table to package.json.
 */
function stack(c) {
  const W = 1040
  const groups = [
    ["Frontend", "frame", [
      ["Next.js 16", "App Router, Turbopack"],
      ["React 19", "with the React Compiler"],
      ["Tailwind CSS 4", "Counter's oklch() tokens"],
      ["ui-sdk", "drawers and the calendar"],
    ]],
    ["Backend & data", "db", [
      ["Prisma 7", "with @prisma/adapter-pg"],
      ["Postgres", "Neon, pgvector, pg_trgm"],
      ["NextAuth 4", "credentials, JWT sessions"],
      ["Zod 4", "input validation"],
    ]],
    ["AI", "spark", [
      ["AI SDK 6", "Ask, streamed with tools"],
      ["OpenAI", "chat, voice, invoices"],
      ["Google Gemini", "invoice backup read"],
      ["pgvector", "ingredient matching"],
    ]],
    ["Jobs & ML", "clock", [
      ["GitHub Actions", "22 scheduled workflows"],
      ["Python 3.12", "the nightly ml/ job"],
      ["XGBoost 2", "revenue, orders, items"],
      ["MAPIE", "P10–P90 intervals"],
    ]],
    ["Infrastructure", "layers", [
      ["Vercel", "hosting, Node functions"],
      ["Upstash Redis", "cache, limits, TV check-ins"],
      ["Cloudflare R2", "files and backups"],
      ["Pusher · Resend", "TV pings, email"],
    ]],
    ["Quality", "check", [
      ["TypeScript 7", "app and scripts/"],
      ["Vitest 4", "unit and contract tests"],
      ["Playwright", "browser tests with axe"],
      ["pytest 8", "the ML pipeline"],
    ]],
  ]
  const cols = 3, gap = 16, x0 = 32, y0 = 32
  const cw = (W - 2 * x0 - (cols - 1) * gap) / cols, ch = 284
  const rows = Math.ceil(groups.length / cols)
  const H = y0 * 2 + rows * ch + (rows - 1) * gap

  const glyph = (k, x, y, i) => {
    const st = `fill="none" stroke="${c.ink}" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"`
    const dot = (cx, cy, col) => `<circle class="g g${i}" cx="${cx}" cy="${cy}" r="3.2" fill="${col}"/>`
    switch (k) {
      case "frame": return `<g ${st}><rect x="${x}" y="${y + 3}" width="30" height="24" rx="4"/><path d="M${x} ${y + 10} H${x + 30}"/></g>${dot(x + 5, y + 6.5, c.accent)}`
      case "db": return `<g ${st}><ellipse cx="${x + 15}" cy="${y + 6}" rx="12" ry="4"/><path d="M${x + 3} ${y + 6} V${y + 24} c0 5.5 24 5.5 24 0 V${y + 6} M${x + 3} ${y + 15} c0 5.5 24 5.5 24 0"/></g>${dot(x + 27, y + 24, c.accent)}`
      case "spark": return `<g ${st}><path d="M${x + 14} ${y + 2} l3 9 l9 3 l-9 3 l-3 9 l-3 -9 l-9 -3 l9 -3 z"/></g>${dot(x + 27, y + 4, c.signal)}`
      case "clock": return `<g ${st}><circle cx="${x + 15}" cy="${y + 15}" r="12"/><path d="M${x + 15} ${y + 8} V${y + 15} l5 3"/></g>${dot(x + 27, y + 4, c.sync)}`
      case "layers": return `<g ${st}><path d="M${x + 15} ${y + 3} l13 6 l-13 6 l-13 -6 z M${x + 2} ${y + 15} l13 6 l13 -6 M${x + 2} ${y + 21} l13 6 l13 -6"/></g>${dot(x + 28, y + 26, c.tv)}`
      case "check": return `<g ${st}><path d="M${x + 15} ${y + 2} l11 4 v8 c0 7 -5 12 -11 14 c-6 -2 -11 -7 -11 -14 v-8 z"/></g><path class="g g${i}" d="M${x + 10} ${y + 15} l3.5 3.5 l6.5 -7" fill="none" stroke="${c.good}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>`
    }
  }
  let s = ""
  groups.forEach(([title, g, items], i) => {
    const x = x0 + (i % cols) * (cw + gap), y = y0 + Math.floor(i / cols) * (ch + gap)
    s += rect(x, y, cw, ch, c.surface, c.line)
    s += glyph(g, x + 20, y + 20, i)
    s += `<text class="gt" x="${x + 66}" y="${y + 42}">${esc(title)}</text>`
    s += `<line x1="${x + 20}" x2="${x + cw - 20}" y1="${y + 66}" y2="${y + 66}" stroke="${c.line}"/>`
    items.forEach(([n, r], j) => {
      const iy = y + 98 + j * 48
      s += `<text class="nm" x="${x + 20}" y="${iy}">${esc(n)}</text>`
      s += `<text class="ds" x="${x + 20}" y="${iy + 20}">${esc(r)}</text>`
    })
  })
  return min(`${svgOpen(W, H, "Restaurant Dashboard technology stack",
    "Six groups. Frontend: Next.js 16 with the App Router and Turbopack, React 19 with the React Compiler, Tailwind CSS 4 with Counter's oklch tokens, ui-sdk drawers and calendar. Backend and data: Prisma 7 with the pg adapter, Postgres on Neon with pgvector and pg_trgm, NextAuth 4 credential sessions, Zod 4. AI: AI SDK 6 for Ask, OpenAI for chat, voice and invoices, Google Gemini as the invoice backup, pgvector for ingredient matching. Jobs and ML: GitHub Actions with 22 scheduled workflows, Python 3.12, XGBoost 2, MAPIE intervals. Infrastructure: Vercel, Upstash Redis, Cloudflare R2, Pusher and Resend. Quality: TypeScript 7, Vitest 4, Playwright with axe, pytest 8.")}
<style>
.gt{font:700 19px ${DISPLAY};letter-spacing:-.01em;fill:${c.ink}}
.nm{font:600 16px ${SANS};fill:${c.ink}}
.ds{font:400 14.5px ${SANS};fill:${c.ink2}}
.g{animation:glow 9s ease-in-out infinite}
.g1{animation-delay:1.5s}.g2{animation-delay:3s}.g3{animation-delay:4.5s}.g4{animation-delay:6s}.g5{animation-delay:7.5s}
@keyframes glow{0%,100%{opacity:1}8%{opacity:.2}16%{opacity:1}}
@media (prefers-reduced-motion:reduce){.g{animation:none}}
</style>
${frame(c, W, H)}
${s}
</svg>`)
}

for (const theme of ["light", "dark"]) {
  writeFileSync(join(out, `hero-${theme}.svg`), hero(P[theme]))
  writeFileSync(join(out, `arch-runtime-${theme}.svg`), runtime(P[theme]))
  writeFileSync(join(out, `arch-pipeline-${theme}.svg`), pipeline(P[theme]))
  writeFileSync(join(out, `stack-${theme}.svg`), stack(P[theme]))
}
console.log("ok")
