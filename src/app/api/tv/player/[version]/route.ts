import { playerHtml } from "@/lib/screens/player-html"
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
  return new Response(playerHtml({ base: new URL(request.url).origin, app: true }), {
    headers: {
      ...CORS,
      "content-type": "text/html; charset=utf-8",
      "cache-control": "public, max-age=31536000, s-maxage=31536000, immutable",
      "x-robots-tag": "noindex, nofollow",
    },
  })
}
