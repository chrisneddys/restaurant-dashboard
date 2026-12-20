export default function Loading() {
  return (
    <main className="page" aria-busy="true">
      <header className="head">
        <div>
          <p className="head__brand">Chris N Eddy&apos;s</p>
          <h1 className="head__title">Leaders</h1>
          <p className="head__sub">Loading the board…</p>
        </div>
      </header>
      <div className="skeleton" />
    </main>
  )
}
