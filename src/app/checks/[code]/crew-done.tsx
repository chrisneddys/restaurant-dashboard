import { useEffect, useEffectEvent, useState, useSyncExternalStore } from "react"
import type { CrewView } from "@/lib/checks/crew"
import type { Lang, Tx } from "./crew-strings"
import type { ChatStore } from "./chat-store"
import { Icon, Ring } from "./crew-bits"

export type Receipt = {
  store: string
  check: { en: string; es: string }
  day: string
  at: string
  by: string
  late: number
  dueLabel: string
  flagged: number
  tasks: number
  photos: number
  people: string[]
  next: CrewView["next"]
  /** Practice while checks are paused: nothing was saved or sent. */
  practice?: boolean
}

const SIGN_OUT_S = 10
/** The longest the phone stays signed in for a message still on its way. */
const HOLD_S = 60
const never = () => () => {}
const nothing = () => null

/** Sent: the ring closes, the tick draws itself, and the phone signs out for the next person. */
export function Done({ t, lang, receipt, chat, firstName, onHome }: { t: Tx; lang: Lang; receipt: Receipt; chat: ChatStore | null; firstName: string; onHome: () => void }) {
  const talk = useSyncExternalStore(chat?.subscribe ?? never, chat?.read ?? nothing, chat?.read ?? nothing)
  const [{ left, held }, setTime] = useState({ left: SIGN_OUT_S, held: 0 })
  const sending = (talk?.waiting ?? []).some((m) => !m.refused) && held < HOLD_S
  // Empty for the first frame, so the ring has somewhere to close from.
  const [full, setFull] = useState(false)
  const home = useEffectEvent(onHome)
  const second = useEffectEvent(() => setTime((s) => (sending ? { ...s, held: s.held + 1 } : { ...s, left: s.left - 1 })))
  useEffect(() => {
    const frame = window.requestAnimationFrame(() => setFull(true))
    const id = window.setInterval(() => second(), 1000)
    return () => {
      window.cancelAnimationFrame(frame)
      window.clearInterval(id)
    }
  }, [])
  useEffect(() => {
    if (left <= 0) home()
  }, [left])
  const day = new Date(`${receipt.day}T12:00:00Z`).toLocaleDateString(lang === "es" ? "es-US" : "en-US", {
    timeZone: "UTC",
    weekday: "short",
    month: "short",
    day: "numeric",
  })
  return (
    <div className="crw__pad crw__sent">
      <div className="mid">
        <div className="crw__cheer" aria-hidden>
          {Array.from({ length: 12 }, (_, i) => (
            <i key={i} style={{ rotate: `${i * 30}deg` }}>
              <s />
            </i>
          ))}
          <Ring n={full ? 1 : 0} of={1} size={132}>
            <Icon name="tick" size={64} />
          </Ring>
        </div>
        <h1 className="crw__disp">{receipt.practice ? t.practiceDoneTitle(receipt.check[lang]) : t.doneTitle(receipt.check[lang])}</h1>
        <p className="crw__mut crw__lead">{receipt.practice ? t.practiceThanks(firstName) : t.thanks(firstName)}</p>
        <dl>
          <div>
            <dt>{receipt.practice ? t.practiceTitle : t.submitted}</dt>
            <dd>
              {day} · {receipt.at}
            </dd>
          </div>
          {receipt.people.length > 0 && (
            <div>
              <dt>{t.doneBy}</dt>
              <dd>{receipt.people.join(", ")}</dd>
            </div>
          )}
          <div>
            <dt>{t.store}</dt>
            <dd>{t.tasks(receipt.tasks, receipt.photos)}</dd>
          </div>
          {receipt.next && (
            <div>
              <dt>{t.nextCheck}</dt>
              <dd>
                {receipt.next.label[lang]} · {receipt.next.opensLabel}
              </dd>
            </div>
          )}
        </dl>
      </div>
      <button type="button" className="crw__btn q" onClick={onHome}>
        {t.backHome}
      </button>
      <p className="crw__mut crw__out">{sending ? t.sendingMessage : t.signsOut(Math.max(0, left))}</p>
    </div>
  )
}
