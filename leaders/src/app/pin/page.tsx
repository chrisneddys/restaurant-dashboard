import type { Metadata } from "next"
import { PinForm } from "./pin-form"

export const metadata: Metadata = { title: "Enter PIN · Leaders" }

export default function PinPage() {
  return (
    <main className="pin">
      <div className="pin__card">
        <p className="pin__brand">Chris N Eddy&apos;s</p>
        <h1 className="pin__title">Leaders</h1>
        <p className="pin__sub">Enter the PIN to see who runs each store.</p>
        <PinForm />
      </div>
    </main>
  )
}
