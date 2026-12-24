"use client"

import { useEffect, useId, useRef, useState, type ReactNode } from "react"
import { menuKeys, menuTrigger } from "@/components/counter/ui/keys"
import { Icon } from "./icons"

/**
 * A round button that opens a short menu beside it (`sheet`: up from the foot
 * of a phone). Closed by a pick, a press anywhere else, or Escape.
 */
export function RoundMenu({
  icon,
  label,
  sheet = false,
  up = false,
  children,
}: {
  icon: "more" | "plus"
  label: string
  sheet?: boolean
  up?: boolean
  children: (close: () => void) => ReactNode
}) {
  const [open, setOpen] = useState(false)
  const id = useId()
  const box = useRef<HTMLDivElement>(null)
  const close = () => setOpen(false)
  useEffect(() => {
    if (!open) return
    const away = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener("pointerdown", away)
    return () => document.removeEventListener("pointerdown", away)
  }, [open])
  return (
    <div className="cks-menu" data-up={up || undefined} data-sheet={sheet || undefined} ref={box}>
      <button type="button" id={`${id}-b`} className="cks-ic" data-plain={icon === "more" || undefined} aria-label={label} {...menuTrigger({ open, setOpen, menuId: id })}>
        <Icon name={icon} />
      </button>
      {open && (
        <>
          {sheet && <div className="cks-menu__dim" onClick={close} />}
          <div className="cks-menu__box" role="menu" id={id} aria-label={label} onKeyDown={(e) => menuKeys(e, { close, triggerId: `${id}-b` })}>
            {children(close)}
          </div>
        </>
      )}
    </div>
  )
}

/** One line of the menu: what it does, and a smaller line on what that means. */
export function MenuWords({ children, sub }: { children: ReactNode; sub?: string }) {
  return (
    <span>
      {children}
      {sub && <small>{sub}</small>}
    </span>
  )
}
