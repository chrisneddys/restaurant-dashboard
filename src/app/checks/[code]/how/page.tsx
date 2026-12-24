import "@/styles/crew-inventory.css"
import { shortStoreName } from "@/lib/checks/names"
import type { Metadata, Viewport } from "next"
import { checkLink, findStoreByCode, loadCrewView } from "@/lib/checks/crew"
import { crewDoesInventory } from "@/lib/checks/count"
import { HowClient } from "./how-client"

export const dynamic = "force-dynamic"

export const metadata: Metadata = {
  title: "How to do store checks · Chris N Eddy's",
  robots: { index: false, follow: false },
}

export const viewport: Viewport = { width: "device-width", initialScale: 1, viewportFit: "cover" }

/**
 * The how-to guide the owner texts a new crew member from Crew & PINs
 * ("Text how-to"). Public like the check page itself, and it never shows a
 * PIN: the PIN goes in its own text. Today's check times come from the same
 * loader as the crew page, so the guide can't disagree with the list.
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
            <p className="cki-lead">Ask your manager for the store&apos;s current link.</p>
            <p className="cki-lead" lang="es">Este enlace ya no funciona. Pide a tu gerente el enlace nuevo.</p>
          </div>
        </div>
      </main>
    )
  }
  const [view, inventory] = await Promise.all([loadCrewView(store, new Date()), crewDoesInventory(store)])
  return (
    <HowClient
      code={code}
      store={shortStoreName(store.name)}
      link={checkLink(code)}
      closedToday={view.closedToday}
      inventory={inventory}
      checks={view.rows.map((r) => {
        const [from, to] = r.submitLabel.split(" – ")
        return { kind: r.kind, en: r.label.en, es: r.label.es, opens: r.opensLabel, from, to: to ?? from }
      })}
    />
  )
}
