import "@/components/crew-pin/pin-pad.css"
import type { Metadata, Viewport } from "next"
import { findStoreByCode, loadCrewView } from "@/lib/checks/crew"
import { CrewCheckClient } from "./crew-check-client"

export const dynamic = "force-dynamic"

export const metadata: Metadata = {
  title: "Store checks · Chris N Eddy's",
  robots: { index: false, follow: false },
}

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
}

/**
 * The crew page a store's QR poster or texted link opens. Public: no account, no store
 * picker. The code in the URL names exactly one store, and only that store's
 * PINs work here. Everything after the PIN is checked again on submit.
 */
export default async function Page({ params }: { params: Promise<{ code: string }> }) {
  const { code } = await params
  const store = await findStoreByCode(code)
  if (!store) {
    return (
      <main className="ct-root crwpg">
        <div className="crw__col">
          <header className="crw__top">
            <img src="/checks-logo.png" alt="Chris N Eddy's" />
          </header>
          <div className="crw__pad crw__forgot">
            <h1 className="crw__disp">This link isn&apos;t in use</h1>
            <p className="crw__lead">Ask your manager for the store&apos;s current link or poster.</p>
            <p className="crw__lead" lang="es">
              Este enlace ya no funciona. Pide a tu gerente el enlace o el cartel nuevo.
            </p>
          </div>
        </div>
      </main>
    )
  }
  const view = await loadCrewView(store, new Date(), { autoClose: true })
  return <CrewCheckClient code={code} initial={view} />
}
