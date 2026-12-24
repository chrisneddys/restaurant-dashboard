"use client"

import type { CSSProperties } from "react"
import { ModalDialog } from "@/components/counter/modal-dialog"
import { countTextBody, formatUsPhone, howToTextBody, pinTextBody, smsHref } from "@/lib/checks/text"
import { fullName, type CrewPerson, type CrewSpot } from "@/lib/checks/crew-people"
import { Icon } from "../kit"

export type TextKind = "pin" | "how" | "inventory"

/**
 * The message before it goes: written already, in English and Spanish. The
 * button opens the owner's own Messages app with it filled in; nothing is
 * sent until they press send there.
 */
export function TextSheet({ person, spot, kind, onClose }: { person: CrewPerson; spot: CrewSpot; kind: TextKind; onClose: () => void }) {
  const about = { firstName: person.firstName, storeName: spot.store, link: spot.link }
  const body =
    kind === "how" ? howToTextBody(about) : kind === "inventory" ? countTextBody({ ...about, pin: spot.pin ?? "" }) : pinTextBody({ ...about, pin: spot.pin ?? "" })
  return (
    <ModalDialog className="cwc-text" aria-label={`Text ${person.firstName}`} onClose={onClose} onClick={onClose}>
      <div className="cwc-text__in" onClick={(e) => e.stopPropagation()}>
        <div className="cwc-text__top">
          <span>
            <b>To {fullName(person)}</b>
            <small>{formatUsPhone(person.phone)}</small>
          </span>
          <button type="button" className="cwc-x" aria-label="Close message" onClick={onClose}>
            <Icon name="x" />
          </button>
        </div>
        <div className="cwc-text__body">
          {body.split("\n\n").map((part, i) => (
            <p key={part} className="ckk-in" style={{ "--i": i + 1 } as CSSProperties}>
              {part}
            </p>
          ))}
        </div>
        <a className="cu-btn cu-btn--primary cwc-wide" href={smsHref(person.phone, body)} onClick={onClose}>
          <Icon name="msg" />
          Open in Messages
        </a>
        <small className="cwc-text__foot">It is already written. You press send.</small>
      </div>
    </ModalDialog>
  )
}
