import { loadLeaders } from "@/lib/load"
import { Board } from "./board"
import { leave } from "./pin/actions"

export const dynamic = "force-dynamic"

export default async function Page() {
  const data = await loadLeaders()
  return (
    <main className="page">
      <header className="head">
        <div>
          <p className="head__brand">Chris N Eddy&apos;s</p>
          <h1 className="head__title">Leaders</h1>
          <p className="head__sub">Who runs each store, and how they&apos;re doing</p>
        </div>
        <form action={leave}>
          <button type="submit" className="btn btn--quiet">
            Lock
          </button>
        </form>
      </header>
      {data.stores.length === 0 ? <p className="answer">No stores to show yet.</p> : <Board data={data} />}
    </main>
  )
}
