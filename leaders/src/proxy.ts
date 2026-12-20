import { NextResponse, type NextRequest } from "next/server"
import { COOKIE, tokenOk } from "@/lib/pin"

/** Every page and action needs the PIN cookie, except the PIN screen itself. */
export function proxy(req: NextRequest) {
  if (tokenOk(req.cookies.get(COOKIE)?.value)) return NextResponse.next()
  if (req.method !== "GET") return new NextResponse("Enter the PIN first", { status: 401 })
  const url = req.nextUrl.clone()
  url.pathname = "/pin"
  url.search = ""
  return NextResponse.redirect(url)
}

export const config = {
  matcher: ["/((?!pin|_next/static|_next/image|favicon.ico|icon.png|apple-icon.png).*)"],
}
