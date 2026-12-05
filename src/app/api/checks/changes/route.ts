import { NextResponse } from "next/server"
import { getServerSession } from "next-auth"
import { authOptions, hasOwnerAccess } from "@/lib/auth"
import { checksGen } from "@/lib/checks/state-gate"

/**
 * The owner's Store checks Today page asks here while it is on screen:
 * a counter that moves whenever anything on any check is written (a crew
 * tick, a submit, an owner's edit; `state-gate.ts`). One Redis read, no
 * database, so the page reloads its figures only when there is something new.
 * `gen` is null without Redis; the page then does nothing.
 */
const NO_STORE = { "Cache-Control": "no-store" }

export async function GET() {
  const session = await getServerSession(authOptions)
  if (!session?.user) return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: NO_STORE })
  if (!hasOwnerAccess(session.user.role)) return NextResponse.json({ error: "Forbidden" }, { status: 403, headers: NO_STORE })
  return NextResponse.json({ gen: await checksGen() }, { headers: NO_STORE })
}
