import { DASHBOARD_ORIGIN, playerHtml } from "@/lib/screens/player-html"
import { PLAYER_VERSION } from "@/lib/screens/limits"
import { tvShutDown } from "@/lib/screens/core"

/**
 * The player the Samsung app downloads when a check-in names a newer one
 * (tizen-app/index.html is a shell that keeps the last good copy; see
 * shell-html.ts). Only the deployed version exists, and a version never
 * changes once deployed (a test pins it), so the CDN may keep it for good.
 * No sign-in: the same page is public at /tv.
 */
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Max-Age": "86400",
}

export function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS })
}

export async function GET(request: Request, { params }: { params: Promise<{ version: string }> }) {
  const shut = tvShutDown(CORS)
  if (shut) return shut
  const { version } = await params
  if (version !== PLAYER_VERSION) return new Response("No such player", { status: 404, headers: { ...CORS, "cache-control": "no-store" } })
  const base = baseFor(request)
  if (!base) return new Response("Bad host", { status: 400, headers: { ...CORS, "cache-control": "no-store" } })
  return new Response(playerHtml({ base, app: true }), {
    headers: {
      ...CORS,
      "content-type": "text/html; charset=utf-8",
      // Kept for good only where it always says the same: production, pointed at the dashboard.
      "cache-control": base === DASHBOARD_ORIGIN ? "public, max-age=31536000, s-maxage=31536000, immutable" : "no-store",
      "x-robots-tag": "noindex, nofollow",
    },
  })
}

/**
 * Where the player calls back. In production always the dashboard: the host
 * header names whatever alias reached the deployment, and this page is cached
 * for good and runs on every TV with its token. Elsewhere (a preview, \`next
 * start\` on a laptop for a test TV) the address the TV used, if it is a plain
 * host name; not \`request.url\`, which behind \`next start\` is the server's own
 * listening address (http://0.0.0.0:3000 on 2026-11-30, which a TV can't reach).
 */
function baseFor(request: Request): string | null {
  if (process.env.VERCEL_ENV === "production") return DASHBOARD_ORIGIN
  const url = new URL(request.url)
  const host = (request.headers.get("x-forwarded-host") ?? request.headers.get("host") ?? url.host).split(",")[0].trim()
  const proto = (request.headers.get("x-forwarded-proto") ?? url.protocol.replace(":", "")).split(",")[0].trim()
  if (!/^[a-z0-9.-]+(:\d{1,5})?$/i.test(host) || !/^https?$/.test(proto)) return null
  return `${proto}://${host}`
}
