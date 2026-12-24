import { shortStoreName } from "@/lib/checks/names"
import { NextRequest, NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { clientIp, rateLimit } from "@/lib/rate-limit"
import { findStoreByCode } from "@/lib/checks/crew"
import { issueCrewPass } from "@/lib/checks/crew-session"
import { COUNT_PASS_KIND, loadCrewCount } from "@/lib/checks/count"
import { chargeWrongPin, pinTryAllowed } from "@/lib/checks/pin-guard"
import { shortName } from "@/lib/checks/data"
import { isValidPin } from "@/lib/checks/setup"
import { todayLA } from "@/lib/checks/time"
import { readDevice, setDeviceCookie } from "@/lib/checks/crew-device"
import { REFUSALS, pinNotOnText } from "@/lib/inventory/count-refusals"

/**
 * The PIN step of the crew inventory count. Same shape and the same limits as
 * the daily check's PIN step (`../../pin/route.ts`): the store's code names
 * the store, only that store's PINs work, and wrong PINs are paced by
 * `pin-guard.ts`. One more condition: the owner has switched this person on to
 * count. A crew PIN that is not switched on is refused exactly like a wrong one.
 *
 * What the PIN buys is a crew pass of kind `inventory-count` and the blind
 * count list. The save and finish routes accept that pass and nothing else.
 */
const PIN_LIMIT = { limit: 20, windowMs: 60_000, identifyBy: "ip" as const }

export async function POST(request: NextRequest, ctx: { params: Promise<{ code: string }> }) {
  const device = readDevice(request)
  return setDeviceCookie(await handle(request, ctx, device.id), device)
}

async function handle(
  request: NextRequest,
  { params }: { params: Promise<{ code: string }> },
  device: string,
): Promise<NextResponse> {
  const limited = await rateLimit(request, PIN_LIMIT)
  if (limited) return limited

  const { code } = await params
  const store = await findStoreByCode(code)
  if (!store) return NextResponse.json({ error: REFUSALS.linkGone }, { status: 404 })

  const body = (await request.json().catch(() => null)) as { pin?: unknown } | null
  const pin = typeof body?.pin === "string" ? body.pin : ""
  if (!isValidPin(pin)) return NextResponse.json({ error: REFUSALS.pinDigits }, { status: 400 })

  const ip = clientIp(request)
  if (!(await pinTryAllowed(store, ip, device))) {
    return NextResponse.json(
      { error: REFUSALS.pinLocked },
      { status: 429, headers: { "Retry-After": "600" } },
    )
  }

  const now = new Date()
  // Only people switched on for inventory are looked for. A crew PIN that is
  // right but not switched on gets the same answer, and the same charge, as a
  // wrong one: this route is open at every hour, and a different answer would
  // tell anyone holding the link which PINs are real.
  const crew = await prisma.crewMember.findFirst({
    where: { storeId: store.id, pin, active: true, canCount: true, store: { accountId: store.accountId } },
    select: { id: true, firstName: true, lastName: true },
  })
  if (!crew) {
    await chargeWrongPin(store, ip, device, now)
    return NextResponse.json(
      { error: pinNotOnText(store.name) },
      { status: 401 },
    )
  }

  // A manager counts more than one store: the other stores of this account
  // where the same person (same name, same PIN) is also switched on. Only ever
  // sent after a PIN that opens this store, and each store still checks the
  // PIN itself when it is picked.
  // Read beside the list, not before it: the person is waiting on both.
  const elsewhereRead = prisma.crewMember.findMany({
    where: {
      pin,
      active: true,
      canCount: true,
      firstName: crew.firstName,
      lastName: crew.lastName,
      storeId: { not: store.id },
      store: { accountId: store.accountId, isActive: true, checkCode: { not: null } },
    },
    select: { store: { select: { name: true, checkCode: true } } },
    orderBy: { store: { name: "asc" } },
  })
  const [elsewhere, view] = await Promise.all([elsewhereRead, loadCrewCount(store)])

  return NextResponse.json(
    {
      pass: issueCrewPass({ storeId: store.id, crewMemberId: crew.id, kind: COUNT_PASS_KIND, day: todayLA(now) }),
      firstName: crew.firstName,
      name: shortName(crew.firstName, crew.lastName),
      view,
      otherStores: elsewhere.flatMap((c) => (c.store.checkCode ? [{ code: c.store.checkCode, name: shortStoreName(c.store.name) }] : [])),
    },
    { headers: { "Cache-Control": "no-store" } },
  )
}
