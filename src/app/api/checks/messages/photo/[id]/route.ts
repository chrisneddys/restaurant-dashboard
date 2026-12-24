import { NextRequest, NextResponse } from "next/server"
import { getServerSession } from "next-auth"
import { authOptions, hasOwnerAccess } from "@/lib/auth"
import { serveMessagePhoto } from "@/lib/checks/message-photo"
import { rateLimit, RATE_LIMIT_TIERS } from "@/lib/rate-limit"

/** A photo in a check's conversation, for owners of the store's account. */
export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const limited = await rateLimit(request, RATE_LIMIT_TIERS.beacon)
  if (limited) return limited
  const session = await getServerSession(authOptions)
  if (!session?.user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  if (!hasOwnerAccess(session.user.role)) return NextResponse.json({ error: "Forbidden" }, { status: 403 })
  return serveMessagePhoto(request.url, { id: (await params).id, store: { accountId: session.user.accountId } })
}
