import { NextRequest, NextResponse } from "next/server"
import { findStoreByCode } from "@/lib/checks/crew"
import { crewFromPass } from "@/lib/checks/marks"
import { serveMessagePhoto } from "@/lib/checks/message-photo"
import { CREW_PASS_HEADER } from "@/lib/checks/message-types"
import { rateLimit } from "@/lib/rate-limit"

/** A photo in a check's conversation, for crew signed in to that check. */
const LIMIT = { limit: 120, windowMs: 60_000, identifyBy: "ip" as const }

export async function GET(request: NextRequest, { params }: { params: Promise<{ code: string; id: string }> }) {
  const limited = await rateLimit(request, LIMIT)
  if (limited) return limited
  const { code, id } = await params
  const store = await findStoreByCode(code)
  if (!store) return NextResponse.json({ error: "This link is no longer in use." }, { status: 404 })
  const crew = await crewFromPass(store, request.headers.get(CREW_PASS_HEADER) ?? "")
  if (!crew) return NextResponse.json({ error: "Your PIN has timed out. Enter it again." }, { status: 401 })
  return serveMessagePhoto(request.url, { id, storeId: store.id, kind: crew.kind as "MORNING" | "EVENING", store: { accountId: store.accountId } })
}
