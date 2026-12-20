"use client"

import { useLayoutEffect, useRef, type ButtonHTMLAttributes, type ComponentPropsWithoutRef, type ReactNode } from "react"

/** The browser's own modal <dialog>: top layer, Tab stays inside, Escape asks to close. */
export function ModalDialog({ onClose, className, children, ...rest }: Omit<ComponentPropsWithoutRef<"dialog">, "open" | "onClose" | "onCancel"> & { onClose?: () => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  const closeRef = useRef(onClose)
  useLayoutEffect(() => {
    closeRef.current = onClose
  })
  useLayoutEffect(() => {
    const d = ref.current
    if (d && !d.open) {
      if (typeof d.showModal === "function") d.showModal()
      else d.setAttribute("open", "")
    }
    return () => {
      if (d?.open) d.close()
    }
  }, [])
  return (
    <dialog
      ref={ref}
      className={`dlg ${className ?? ""}`}
      onCancel={(e) => {
        e.preventDefault()
        closeRef.current?.()
      }}
      {...rest}
    >
      {children}
    </dialog>
  )
}

export function Button({
  variant,
  state,
  className,
  type = "button",
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: "primary" | "quiet"; state?: "busy" }) {
  return (
    <button
      type={type}
      className={`btn${variant ? ` btn--${variant}` : ""}${className ? ` ${className}` : ""}`}
      data-state={state}
      aria-busy={state === "busy" || undefined}
      {...rest}
    />
  )
}

export function Answer({ children }: { children: ReactNode }) {
  return <p className="answer">{children}</p>
}
