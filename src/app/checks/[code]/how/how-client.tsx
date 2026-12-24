"use client"

import { useEffect, useRef, useState, useSyncExternalStore } from "react"
import "@/styles/crew-inventory.css"
import "@/styles/crew-how.css"
import type { Lang } from "@/components/count-flow/text"
import { pickLang, readLang, subscribeLang } from "../inventory/crew-lang"
import { Ico, LangSwitch } from "../inventory/parts"
import { StepArt, type StepId } from "./how-art"

/** One check's times, as the crew page says them. */
export type HowCheck = { kind: string; en: string; es: string; opens: string; from: string; to: string }

type Say = Record<Lang, [title: string, text: string]>
/** Each step is what the crew page does today (crew-check-client.tsx): change them together. */
const STEPS: Array<{ id: StepId; say: Say }> = [
  { id: "scan", say: {
    en: ["Scan the code on the wall", "Or open the link in your text. Then tap the check that is open now."],
    es: ["Escanea el código de la pared", "O abre el enlace del mensaje. Luego toca la revisión que está abierta."] } },
  { id: "pin", say: {
    en: ["Enter your PIN", "Your manager texts it to you separately. Keep it to yourself."],
    es: ["Escribe tu PIN", "Tu gerente te lo manda en otro mensaje. No lo compartas."] } },
  { id: "task", say: {
    en: ["Do the task, then tap it", "Every tick saves by itself."],
    es: ["Haz la tarea y luego tócala", "Cada marca se guarda sola."] } },
  { id: "photo", say: {
    en: ["Take the photo if it asks", "Use the camera right then. Old photos don’t work."],
    es: ["Toma la foto si la pide", "Usa la cámara en ese momento. No sirven fotos viejas."] } },
  { id: "note", say: {
    en: ["Something wrong? Say so", "Tap ⋯ next to the task and pick Done, but something’s wrong. Or tap Messages and write to the owner."],
    es: ["¿Algo anda mal? Dilo", "Toca ⋯ junto a la tarea y elige Hecha, pero hay un problema. O toca Mensajes y escríbele al dueño."] } },
  { id: "submit", say: {
    en: ["Tap Submit", "Do it before the time below. After that the list closes by itself."],
    es: ["Toca Enviar", "Hazlo antes de la hora de abajo. Después la lista se cierra sola."] } },
]
/** Only at a store that has an inventory list and someone on the crew who does it. */
const INVENTORY: (typeof STEPS)[number] = { id: "inventory", say: {
  en: ["Inventory, if you do it", "Open the inventory link in your text and enter the same PIN. Enter each item, then send it."],
  es: ["Inventario, si te toca", "Abre el enlace del inventario en tu mensaje y escribe el mismo PIN. Anota cada artículo y envíalo."] } }

const TEXT = {
  en: {
    title: "How to do store checks", language: "Language", steps: (n: number) => `${n} steps, swipe`, step: "Step", before: "Step before", after: "Next step",
    today: (s: string) => `Today at ${s}`, opens: (t: string) => `Opens ${t}`, submit: (a: string, b: string) => `Submit ${a} to ${b}`, closed: "No checks today. The store is marked closed.",
    pdf: "Save as PDF", open: "Open the checks", link: "Link",
  },
  es: {
    title: "Cómo hacer las revisiones", language: "Idioma", steps: (n: number) => `${n} pasos, desliza`, step: "Paso", before: "Paso anterior", after: "Paso siguiente",
    today: (s: string) => `Hoy en ${s}`, opens: (t: string) => `Abre ${t}`, submit: (a: string, b: string) => `Enviar de ${a} a ${b}`, closed: "Hoy no hay revisiones. La tienda está cerrada.",
    pdf: "Guardar PDF", open: "Abrir revisiones", link: "Enlace",
  },
} as const

const calm = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false

/**
 * The how-to a new crew member is texted: a card a step to swipe through,
 * today's hours at their store, and the way in. Printed (or saved as a PDF)
 * it is one page in the language on screen: every step with its finished drawing.
 */
export function HowClient({ code, store, link, checks, closedToday, inventory }: {
  code: string
  store: string
  link: string
  checks: HowCheck[]
  closedToday: boolean
  inventory: boolean
}) {
  const lang = useSyncExternalStore(subscribeLang, readLang, () => "en" as Lang)
  const t = TEXT[lang]
  const steps = inventory ? [...STEPS, INVENTORY] : STEPS
  const [at, setAt] = useState(0)
  const car = useRef<HTMLDivElement>(null)

  const slide = (i: number) => {
    const box = car.current
    const card = box?.children[Math.max(0, Math.min(steps.length - 1, i))]
    if (box && card instanceof HTMLElement) box.scrollTo({ left: card.offsetLeft - (box.clientWidth - card.offsetWidth) / 2, behavior: calm() ? "auto" : "smooth" })
  }
  // The card in the middle is the step: whether it got there by finger, arrow or dot.
  useEffect(() => {
    const box = car.current
    if (!box || typeof IntersectionObserver === "undefined") return
    const seen = new IntersectionObserver((all) => {
      for (const e of all) if (e.isIntersecting) setAt([...box.children].indexOf(e.target))
    }, { root: box, threshold: 0.6 })
    for (const card of box.children) seen.observe(card)
    return () => seen.disconnect()
  }, [steps.length])

  return (
    <main className="ct-root cki ckg" lang={lang}>
      <div className="cki-scr">
        <div className="cki-top"><img className="cki-logo" src="/checks-logo.png" alt="Chris N Eddy's" /><LangSwitch lang={lang} label={t.language} onPick={pickLang} /></div>
        <div className="cki-body">
          <h1 className="cki-disp">{t.title}</h1>
          <div className="ckg-car" ref={car} tabIndex={0} role="group" aria-label={t.steps(steps.length)}>
            {steps.map((s, i) => {
              const [title, text] = s.say[lang]
              return (
                <section key={s.id} className={i === at ? "ckg-sl on" : "ckg-sl"} aria-label={`${t.step} ${i + 1}`}>
                  <div className="ckg-art"><StepArt id={s.id} lang={lang} label={title} /></div>
                  <h2><i>{i + 1}</i>{title}</h2>
                  <p>{text}</p>
                </section>
              )
            })}
          </div>
          <div className="ckg-nav">
            <button type="button" className="cki-rb" aria-label={t.before} disabled={at === 0} onClick={() => slide(at - 1)}><Ico name="back" /></button>
            <span>{steps.map((s, i) => <button key={s.id} type="button" aria-label={`${t.step} ${i + 1}`} aria-current={i === at ? "step" : undefined} onClick={() => slide(i)} />)}</span>
            <button type="button" className="cki-rb" aria-label={t.after} disabled={at === steps.length - 1} onClick={() => slide(at + 1)}><Ico name="go" /></button>
          </div>
          {(checks.length > 0 || closedToday) && (
            <section className="ckg-tm">
              <h2>{t.today(store)}</h2>
              {closedToday ? <p>{t.closed}</p> : (
                <ul>{checks.map((c) => <li key={c.kind}><b>{c[lang]}</b><span>{t.opens(c.opens)}<br />{t.submit(c.from, c.to)}</span></li>)}</ul>
              )}
            </section>
          )}
          <p className="ckg-link">{t.link}: {link}</p>
        </div>
        <div className="cki-ft ckg-ft">
          <button type="button" className="cki-big q" onClick={() => window.print()}><Ico name="down" />{t.pdf}</button>
          <a className="cki-big" href={`/checks/${code}`}>{t.open}</a>
        </div>
      </div>
    </main>
  )
}
