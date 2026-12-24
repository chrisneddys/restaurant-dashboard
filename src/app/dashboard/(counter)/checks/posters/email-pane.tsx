"use client"

import { useState, type FormEvent } from "react"
import { Button } from "@/components/counter/ui"
import { saveCheckReportEmails } from "@/lib/counter/actions/checks"
import type { LinksData } from "@/lib/counter/adapters/checks-links"
import { Icon } from "../kit"
import { PaneHead, type LinksSave } from "./links-bits"

/** The most addresses the save takes. */
const MOST = 10

/** Who gets each check by email, and a picture of what lands in the inbox. */
export function EmailPane({
  emails,
  ready,
  example,
  save,
  show,
}: {
  emails: string[]
  ready: boolean
  example: LinksData["example"]
  save: LinksSave
  /** Shows a list before it is saved. */
  show: (emails: string[]) => void
}) {
  const [typed, setTyped] = useState("")
  const [wrong, setWrong] = useState<string | null>(null)

  const put = (next: string[], said: string, undo?: () => void) =>
    save("emails", () => saveCheckReportEmails({ emails: next }), { optimistic: () => show(next), said, undo })

  const add = (e: FormEvent) => {
    e.preventDefault()
    const list = [...new Set(typed.toLowerCase().split(/[\s,;]+/).filter(Boolean))]
    if (list.length === 0) return
    const bad = list.find((m) => !/^\S+@\S+\.[a-z]{2,}$/.test(m))
    if (bad) return setWrong(`“${bad}” is not a full email address.`)
    const twice = list.find((m) => emails.includes(m))
    if (twice) return setWrong(`${twice} already gets them.`)
    if (emails.length + list.length > MOST) return setWrong(`Up to ${MOST} people can get them. Take someone off first.`)
    setTyped("")
    setWrong(null)
    put([...emails, ...list], `${list.length === 1 ? list[0] : `${list.length} people`} will get every check.`)
  }
  const remove = (email: string) =>
    put(
      emails.filter((m) => m !== email),
      `${email} removed`,
      () => put(emails, `${email} is back`),
    )

  return (
    <>
      <PaneHead title="Check emails" sub="Sent each time a Morning or Night check comes in" />
      <div className="ckk-scroll ckk-swap ckl-mail">
        <div>
          <h4>Who gets them</h4>
          {emails.length > 0 ? (
            <ul className="ckl-chips">
              {emails.map((m) => (
                <li key={m} className="ckk-in">
                  <span>{m}</span>
                  <button type="button" aria-label={`Remove ${m}`} onClick={() => remove(m)}>
                    <Icon name="x" size={16} />
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="ckl-hint ckk-bad">Nobody gets an email when a check comes in.</p>
          )}
          <form className="ckl-add" noValidate onSubmit={add}>
            <input
              type="email"
              autoComplete="off"
              aria-label="Add an email"
              placeholder="Add an email"
              value={typed}
              onChange={(e) => {
                setWrong(null)
                setTyped(e.target.value)
              }}
            />
            <Button type="submit" variant="primary" disabled={!typed.trim()}>
              Add
            </Button>
          </form>
          {wrong && (
            <p className="ckl-hint ckk-bad ckk-in" role="alert">
              {wrong}
            </p>
          )}
          {!ready && (
            <p className="ckl-hint ckk-warn">
              Email is not switched on for the dashboard yet, so nothing is sent. Whoever looks after the dashboard needs to add the email sender.
            </p>
          )}
        </div>
        <figure className="ckl-inbox" aria-label="Example email">
          <figcaption>
            <small>Example of what arrives</small>
            <b>{example.subject}</b>
            <small>To {emails.length === 0 ? "nobody yet" : emails.length === 1 ? emails[0] : `${emails[0]} and ${emails.length - 1} more`}</small>
          </figcaption>
          {/* The email's own markup, written by checkReportContent from a made-up check: no outside text in it. */}
          <div className="ckl-inbox__paper" inert dangerouslySetInnerHTML={{ __html: example.html }} />
        </figure>
      </div>
    </>
  )
}
