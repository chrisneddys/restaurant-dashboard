import { NextResponse } from "next/server"
import { getServerSession } from "next-auth"
import { authOptions } from "@/lib/auth"
import { findRecords } from "@/lib/counter/adapters/find"
import { rateLimit, RATE_LIMIT_TIERS } from "@/lib/rate-limit"

export const dynamic = "force-dynamic"

/** Search as you type, for the desk palette and the phone's More page. One account's records only. */
export async function GET(req: Request) {
  const session = await getServerSession(authOptions)
  if (!session?.user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  // Typing asks several times in a few seconds, so this takes the roomier tier.
  const limited = await rateLimit(req, RATE_LIMIT_TIERS.beacon)
  if (limited) return limited
  try {
    const groups = await findRecords(session.user.accountId, new URL(req.url).searchParams.get("q") ?? "")
    return NextResponse.json({ groups }, { headers: { "Cache-Control": "private, no-store" } })
  } catch (err) {
    console.error("[find]", err)
    return NextResponse.json({ error: "Search failed" }, { status: 500 })
  }
}
