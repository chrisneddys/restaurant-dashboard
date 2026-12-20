"use client"

export default function Failed({ reset }: { error: Error; reset: () => void }) {
  return (
    <main className="page">
      <p className="answer">The board didn&apos;t load. Check the connection and try again.</p>
      <button type="button" className="btn btn--primary" onClick={reset}>
        Try again
      </button>
    </main>
  )
}
