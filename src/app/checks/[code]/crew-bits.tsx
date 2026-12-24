import type { ReactNode } from "react"
import type { ActiveCheck, CrewMarkState } from "@/lib/checks/crew"
import { stepMarkId, tickSteps } from "@/lib/checks/help"
import type { Lang, Tx } from "./crew-strings"

/** The small pieces every crew screen draws with. No state in here. */

const PATHS = {
  tick: <path d="M5 12.5l4.5 4.5L19 7.5" />,
  camera: (
    <>
      <path d="M3 8h4l2-3h6l2 3h4v11H3z" />
      <circle cx="12" cy="13" r="3.6" />
    </>
  ),
  message: <path d="M12 4c5 0 9 3.2 9 7.3s-4 7.300-9 7.300c-1 0-2-.1-2.900-.4L4.500 20l1-3.600C4 15 3 13.300 3 11.300 3 7.200 7 4 12 4z" />,
  more: <path d="M5 12h.01M12 12h.01M19 12h.01" />,
  how: (
    <>
      <path d="M6 3h9l4 4v14H6z" />
      <path d="M9.500 12h6M9.500 16h6" />
    </>
  ),
  back: <path d="M15 5l-7 7 7 7" />,
  up: <path d="M12 19V5M6 11l6-6 6 6" />,
  noSignal: <path d="M3 3l18 18M5 12.500a10 10 0 0 1 4-2.300M19 12.500a10 10 0 0 0-5-2.500M8.500 16a5 5 0 0 1 6-.500M12 20h.01" />,
  bang: <path d="M12 5v9M12 19h.01" />,
  clock: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 2" />
    </>
  ),
  close: <path d="M6 6l12 12M18 6L6 18" />,
  done: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M8 12.500l2.700 2.700L16 9.500" />
    </>
  ),
} as const
const HEAVY: Partial<Record<keyof typeof PATHS, number>> = { tick: 3, more: 3.4, bang: 3, up: 2.6, back: 2.4, close: 2.4 }

export function Icon({ name, size = 22 }: { name: keyof typeof PATHS; size?: number }) {
  return (
    <svg
      className="crw__ic"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={HEAVY[name] ?? 2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      {PATHS[name]}
    </svg>
  )
}

/** Tasks done as a ring. It slides to its new length; the figure inside is the real count. */
export function Ring({ n, of, size, children }: { n: number; of: number; size: number; children?: ReactNode }) {
  const r = (size - 6) / 2
  const left = of > 0 ? 100 - (n / of) * 100 : 100
  return (
    <span className="crw__ring" style={{ width: size, height: size }}>
      <svg viewBox={`0 0 ${size} ${size}`} aria-hidden>
        <circle cx={size / 2} cy={size / 2} r={r} />
        <circle className="v" cx={size / 2} cy={size / 2} r={r} pathLength={100} strokeDasharray="100 100" strokeDashoffset={left} opacity={n > 0 ? 1 : 0} />
      </svg>
      <b>{children ?? n}</b>
    </span>
  )
}

/** A person's first letter. The owner is yellow, the reader dark, the rest teal; the name is always written too. */
export function Avatar({ name, tone }: { name: string; tone: "owner" | "me" | "crew" }) {
  return (
    <span className={`crw__av ${tone}`} aria-hidden>
      {name.trim()[0]?.toUpperCase() ?? "?"}
    </span>
  )
}

export function LangToggle({ lang, setLang }: { lang: Lang; setLang: (l: Lang) => void }) {
  return (
    <div className="crw__lang" role="group" aria-label="Language / Idioma">
      <button type="button" lang="en" aria-pressed={lang === "en"} onClick={() => setLang("en")}>
        EN
      </button>
      <button type="button" lang="es" aria-pressed={lang === "es"} onClick={() => setLang("es")}>
        ES
      </button>
    </div>
  )
}

/** Said on the store page and over the list while the owner has checks paused. */
export function PracticeBanner({ t }: { t: Tx }) {
  return (
    <div className="crw__ban warn" role="note">
      <Icon name="how" />
      <span>
        <b>{t.practiceTitle}.</b> {t.practiceHelp}
      </span>
    </div>
  )
}

export const localText = (o: { en: string; es: string | null }, lang: Lang) => (lang === "es" && o.es ? o.es : o.en)
export const firstName = (name: string) => name.split(" ")[0]

export type TaskState = { done: boolean; mark: CrewMarkState | undefined; waiting: boolean }

/** Every task's state as this phone shows it: the server's marks with this person's own taps on top. */
export function readTasks(a: ActiveCheck, pending: Readonly<Record<string, boolean>>) {
  const marks = new Map(a.marks.map((m) => [m.itemId, m]))
  const of = (id: string): TaskState => {
    const waiting = id in pending
    const mark = marks.get(id)
    return { done: waiting ? pending[id] : Boolean(mark?.done), mark, waiting }
  }
  const left = new Map(a.sections.map((s) => [s.id, s.items.filter((i) => !of(i.id).done).length]))
  const total = a.sections.reduce((n, s) => n + s.items.length, 0)
  const open = [...left.values()].reduce((n, v) => n + v, 0)
  return { of, left, total, done: total - open, open }
}

/** Steps ticked on a task, when crew tick its steps one by one. */
export function stepsOf(item: ActiveCheck["sections"][number]["items"][number], of: (id: string) => TaskState) {
  if (!item.help?.ticks) return null
  const steps = tickSteps(item.help.en)
  return { total: steps.length, done: steps.filter((_, k) => of(stepMarkId(item.id, k)).done).length }
}

/** A step's words, with each temperature ("375°") in a yellow tag so it can't be misread. */
export function StepText({ text }: { text: string }) {
  const parts = text.split(/(\d{2,3}\s?°F?)/)
  return (
    <>
      {parts.map((p, n) =>
        n % 2 === 1 ? (
          <b key={n} className="crw__temp">
            {p.replace(/\s/g, "")}
          </b>
        ) : (
          p
        ),
      )}
    </>
  )
}
