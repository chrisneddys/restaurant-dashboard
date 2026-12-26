import "@/components/crew-pin/pin-pad.css"
import "@/styles/crew-inventory.css"
import { shortStoreName } from "@/lib/checks/names"
import type { Metadata, Viewport } from "next"
import { findStoreByCode } from "@/lib/checks/crew"
import { CrewCountClient } from "./crew-count-client"

export const dynamic = "force-dynamic"

export const metadata: Metadata = {
  title: "Inventory · Chris N Eddy's",
  robots: { index: false, follow: false },
}

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  // The keyboard (Find is the one place it opens) shrinks the page itself, so
  // the matches under the box stay in sight above the keys.
  interactiveWidget: "resizes-content",
}

/**
 * The inventory count a crew member opens from a texted link. Public, like
 * the daily check beside it: the code in the URL names one store, and nothing
 * about the count is sent until a PIN the owner switched on for inventory is
 * entered. The page itself carries only the store's name.
 */
export default async function Page({ params }: { params: Promise<{ code: string }> }) {
  const { code } = await params
  const store = await findStoreByCode(code)
  if (!store) {
    return (
      <main className="ct-root cki">
        <div className="cki-scr">
          <div className="cki-top"><img className="cki-logo" src="/checks-logo.png" alt="Chris N Eddy's" /></div>
          <div className="cki-body">
            <h1 className="cki-disp">This link isn&apos;t in use</h1>
            <p className="cki-lead">Ask your manager for the store&apos;s current inventory link.</p>
            <p className="cki-lead" lang="es">Este enlace ya no funciona. Pide a tu gerente el enlace nuevo.</p>
          </div>
        </div>
      </main>
    )
  }
  return <CrewCountClient code={code} storeName={shortStoreName(store.name)} />
}
