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
  // The keyboard shrinks the page itself, on every browser: the screen then
  // knows the room it has and keeps the box being typed in above the keys.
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
      <main className="ct-root ckc ckb">
        <div className="ckc__col">
          <header className="ckb__band">
            <img src="/checks-logo.png" alt="Chris N Eddy's" />
          </header>
          <div style={{ display: "grid", gap: 10, textAlign: "center", marginTop: 24 }}>
            <h1>This link isn&apos;t in use</h1>
            <p className="ckc__dim">Ask your manager for the store&apos;s current inventory link.</p>
            <p className="ckc__dim">Este enlace ya no funciona. Pide a tu gerente el enlace nuevo.</p>
          </div>
        </div>
      </main>
    )
  }
  return <CrewCountClient code={code} storeName={shortStoreName(store.name)} />
}
