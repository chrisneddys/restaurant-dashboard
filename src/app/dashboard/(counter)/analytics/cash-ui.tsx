"use client"

import "@/styles/counter-cash.css"

import { useState, type CSSProperties, type ReactNode } from "react"
import { Split } from "@/app/dashboard/(counter)/checks/kit"
import { BigNumber } from "@/components/counter/ui"
import { useSurfaceHref } from "@/components/counter"
import { missingWords, noDrawerWords, type CashDay, type CashDrawer, type CashStoreWeek, type CashSum, type CashView, type CashWeek } from "@/lib/counter/cash-days"

/**
 * The Cash tab, shared by the desk and the phone and by the group and store
 * pages: the cash each day should have left in the drawer, Monday to Sunday,
 * how its drawers were counted, and the picked day or week opened beside it. Every figure and share of a
 * bar arrives from `cash-days.ts`; this file only lays them out.
 */
const css = (v: Record<string, string | number>) => v as CSSProperties

/** What is open: one store's whole week, or one day of it. */
type Picked = { store: string; day: number | null }

export function CashPanel({ v }: { v: CashView }) {
  // A new range or store is a new set of weeks: start again on its last one.
  return <Cash key={`${v.weeks[v.weeks.length - 1].key}|${v.stores.map((s) => s.id).join()}`} v={v} />
}

function Cash({ v }: { v: CashView }) {
  const [at, setAt] = useState(v.weeks.length - 1)
  const [picked, setPicked] = useState<Picked>({ store: v.stores[0].id, day: null })
  /** Phone only: the picked day or week is on screen. */
  const [open, setOpen] = useState(false)

  const week = v.weeks[at]
  const store = v.stores.find((s) => s.id === picked.store) ?? v.stores[0]
  const mine = week.byStore[store.id]
  // A day with no figure in this week (closed, still to come) opens its week.
  const day = picked.day !== null && mine.days[picked.day].sum ? mine.days[picked.day] : null
  const pick = (next: Picked) => {
    setPicked(next)
    setOpen(true)
  }

  return (
    <div className="csh">
      <div className="csh-top">
        <div className="csh-say">
          <BigNumber label="Cash that should be there" value={week.total} />
          <p>{week.sentence}</p>
        </div>
        <div className="csh-wk">
          <button type="button" aria-label="Week before" disabled={at === 0} onClick={() => setAt(at - 1)}>
            ‹
          </button>
          <span aria-live="polite">
            <b>{week.label}</b>
            {week.when ? <small>{week.when}</small> : null}
          </span>
          <button type="button" aria-label="Week after" disabled={at === v.weeks.length - 1} onClick={() => setAt(at + 1)}>
            ›
          </button>
        </div>
      </div>

      <Split
        open={open}
        onClose={() => setOpen(false)}
        title={`${store.name}, ${day ? day.label : week.label}`}
        list={<Grid v={v} week={week} store={store.id} day={day ? picked.day : null} onPick={pick} />}
      >
        <div className="ckk-head">
          <i className="csh-dot" style={css({ "--c": `var(--ct-store-${(store.tone % 3) + 1})` })} aria-hidden />
          <div>
            <b>
              {store.name}, {day ? day.label : week.label}
            </b>
            <small>{day ? (day.note === "So far" ? "Today so far" : "Cash that should be there") : (week.when ?? "Monday to Sunday")}</small>
          </div>
        </div>
        <div className="ckk-scroll csh-card ckk-swap" key={`${store.id}${week.key}${day?.day ?? ""}`}>
          <Sum sum={day?.sum ?? mine.sum} tone={store.tone} />
          {!day && mine.missing > 0 ? <p className="csh-warn">{missingWords(mine.missing)}</p> : null}
          {day?.noDrawer && day.note !== "So far" ? (
            <p className="csh-warn">Otter has no drawer record for this day, so cash put in or taken out isn&apos;t known.</p>
          ) : !day && mine.noDrawer > 0 ? (
            <p className="csh-warn">{noDrawerWords(mine.noDrawer)}. Cash put in or taken out on those days isn&apos;t known.</p>
          ) : null}
          <p className="csh-note">Starting cash isn&apos;t included. It stays in the drawer.</p>

          {day ? <Drawers day={day} store={store.id} /> : <Counts week={mine} />}

          <h3>Day by day</h3>
          <Days week={mine} tone={store.tone} day={day ? picked.day : null} onPick={(d) => setPicked({ store: store.id, day: d })} />

          {day ? (
            <button type="button" className="csh-all" onClick={() => setPicked({ store: store.id, day: null })}>
              See the whole week
            </button>
          ) : (
            <>
              <h3>Week by week</h3>
              <Weeks v={v} at={at} store={store} onPick={setAt} />
            </>
          )}
        </div>
      </Split>
    </div>
  )
}

/** Day by store, with the week's own total under each store. */
function Grid({ v, week, store, day, onPick }: { v: CashView; week: CashWeek; store: string; day: number | null; onPick: (p: Picked) => void }) {
  const col = v.stores.findIndex((s) => s.id === store)
  const names = week.byStore[v.stores[0].id].days
  return (
    <div className="csh-grid" style={css({ "--n": v.stores.length })}>
      <span />
      {v.stores.map((s) => (
        <span key={s.id} className="csh-grid__s">
          <i className="csh-dot" style={css({ "--c": `var(--ct-store-${(s.tone % 3) + 1})` })} aria-hidden />
          {s.name}
        </span>
      ))}
      {names.map((n, d) => (
        <Row key={n.weekday} name={n.weekday} sub={n.date}>
          {v.stores.map((s, i) => {
            const c = week.byStore[s.id].days[d]
            const at = css({ "--i": d + i })
            if (!c.sum)
              return (
                <span key={s.id + week.key} className="csh-c is-off ckk-in" style={at}>
                  {c.note}
                </span>
              )
            return (
              <button
                key={s.id + week.key}
                type="button"
                className={`csh-c ckk-in${c.noDrawer ? " is-thin" : ""}`}
                style={at}
                aria-pressed={s.id === store && day === d}
                aria-label={`${s.name}, ${c.label}: ${c.sum.exact} should be there${c.note ? `, ${c.note.toLowerCase()}` : ""}${c.gap ? `, drawer ${c.gap.exact.toLowerCase()}` : ""}`}
                onClick={() => onPick({ store: s.id, day: d })}
              >
                <b>{c.sum.short}</b>
                {c.gap && c.gap.tone !== "none" ? (
                  <small className={`is-${c.gap.tone}`}>{c.gap.text}</small>
                ) : c.note || c.gap ? (
                  <small>{c.note ?? c.gap?.text}</small>
                ) : null}
              </button>
            )
          })}
        </Row>
      ))}
      <Row name="Week" sub="Total">
        {v.stores.map((s, i) => (
          <button
            key={s.id + week.key}
            type="button"
            className="csh-c is-week ckk-in"
            style={css({ "--i": 7 + i })}
            aria-pressed={s.id === store && day === null}
            aria-label={`${s.name}, ${week.label}: ${week.byStore[s.id].sum.exact} should be there${week.byStore[s.id].gap ? `, drawers ${week.byStore[s.id].gap!.exact.toLowerCase()}` : ""}`}
            onClick={() => onPick({ store: s.id, day: null })}
          >
            <b>{week.byStore[s.id].sum.short}</b>
            {week.byStore[s.id].gap ? <small className={`is-${week.byStore[s.id].gap!.tone}`}>{week.byStore[s.id].gap!.text}</small> : null}
          </button>
        ))}
      </Row>
      <i className="csh-sel" style={css({ "--x": col, "--y": day ?? 7 })} aria-hidden />
    </div>
  )
}

function Row({ name, sub, children }: { name: string; sub: string; children: ReactNode }) {
  return (
    <>
      <span className="csh-grid__d">
        {name}
        <small>{sub}</small>
      </span>
      {children}
    </>
  )
}

/** The sum, drawn in the order it is added: each bar starts where the last ended. */
function Sum({ sum, tone }: { sum: CashSum; tone: number }) {
  return (
    <ul className="csh-sum" style={css({ "--c": `var(--ct-store-${(tone % 3) + 1})` })}>
      {sum.steps.map((s, i) => (
        <li key={s.key}>
          <span>{s.label}</span>
          <span className="csh-bar" aria-hidden>
            <i className={`ckk-grow is-${s.key}`} style={css({ "--i": i * 2, left: `${s.from * 100}%`, width: `${s.size * 100}%` })} />
          </span>
          <b>{s.text}</b>
        </li>
      ))}
      <li className="is-total">
        <span>Should be</span>
        <span className="csh-bar" aria-hidden>
          <i className="ckk-grow is-total" style={css({ "--i": sum.steps.length * 2, left: 0, width: `${sum.size * 100}%` })} />
        </span>
        <b>{sum.exact}</b>
      </li>
    </ul>
  )
}

/** The drawers opened on the picked day: what each should hold, what was counted, and the difference. */
function Drawers({ day, store }: { day: CashDay; store: string }) {
  const href = useSurfaceHref()
  if (day.drawers.length === 0)
    return day.sameAs ? (
      <>
        <h3>Drawer count</h3>
        <p className="csh-note">The drawer opened {day.sameAs} was still in use, so its count is on that day.</p>
      </>
    ) : null
  const off = day.drawers.some((d) => d.gap.tone === "short" || d.gap.tone === "over")
  return (
    <>
      <h3>{day.drawers.length === 1 ? "Drawer count" : "Drawer counts"}</h3>
      {day.drawers.map((d, i) => (
        <Drawer key={d.key} d={d} i={i} />
      ))}
      {off ? (
        <a className="csh-all is-link" href={href(`/dashboard/checks?check=${store}~now~EVENING&tab=messages`)}>
          Message the crew
        </a>
      ) : null}
    </>
  )
}

function Drawer({ d, i }: { d: CashDrawer; i: number }) {
  return (
    <div className="csh-dr ckk-in" style={css({ "--i": i })}>
      <p>{d.when}</p>
      <dl>
        <div>
          <dt>Should be</dt>
          <dd>{d.should}</dd>
        </div>
        <div>
          <dt>Counted</dt>
          <dd>{d.counted ?? "–"}</dd>
        </div>
        <div>
          <dt>Result</dt>
          <dd className={`is-${d.gap.tone}`}>{d.gap.exact}</dd>
        </div>
      </dl>
      <small>{d.why ?? d.how}</small>
      {d.why ? <small>{d.how}</small> : null}
    </div>
  )
}

/** The week's counted drawers: how many, and all the short and all the over ones added up. */
function Counts({ week }: { week: CashStoreWeek }) {
  if (week.counted === 0 && !week.uncounted) return null
  return (
    <>
      <h3>Drawer counts</h3>
      <div className="csh-dr">
        <dl>
          <div>
            <dt>Counted</dt>
            <dd>{week.counted}</dd>
          </div>
          <div>
            <dt>Short</dt>
            <dd>{week.short ?? "–"}</dd>
          </div>
          <div>
            <dt>Over</dt>
            <dd>{week.over ?? "–"}</dd>
          </div>
        </dl>
        <small>{week.uncounted ?? "Short or over is worked out drawer by drawer, starting cash included."}</small>
      </div>
    </>
  )
}

function Days({ week, tone, day, onPick }: { week: CashStoreWeek; tone: number; day: number | null; onPick: (d: number) => void }) {
  return (
    <div className="csh-days" style={css({ "--c": `var(--ct-store-${(tone % 3) + 1})` })}>
      {week.days.map((d, i) => (
        <button
          key={d.day}
          type="button"
          disabled={!d.sum}
          aria-pressed={day === i}
          aria-label={d.sum ? `${d.label}, ${d.sum.exact}` : `${d.label}${d.note ? `, ${d.note.toLowerCase()}` : ""}`}
          onClick={() => onPick(i)}
        >
          <span>{d.sum ? d.sum.short : "–"}</span>
          <span className="csh-days__b" aria-hidden>
            <i className="ckk-rise" style={css({ "--i": i, height: `${d.bar * 100}%` })} />
          </span>
          <small>{d.weekday}</small>
        </button>
      ))}
    </div>
  )
}

/** Eight weeks at most (`CASH_WEEKS`), newest first. */
function Weeks({ v, at, store, onPick }: { v: CashView; at: number; store: CashView["stores"][number]; onPick: (at: number) => void }) {
  return (
    <ul className="csh-weeks" style={css({ "--c": `var(--ct-store-${(store.tone % 3) + 1})` })}>
      {v.weeks
        .map((w, i) => ({ w, i, s: w.byStore[store.id] }))
        .reverse()
        .map(({ w, i, s }, n) => (
          <li key={w.key}>
            <button type="button" aria-current={i === at || undefined} onClick={() => onPick(i)}>
              <span>
                {w.label}
                {w.when ? <small>{w.when}</small> : null}
              </span>
              <span className="csh-bar" aria-hidden>
                <i className="ckk-grow is-sales" style={css({ "--i": n, left: 0, width: `${s.bar * 100}%` })} />
              </span>
              <b>{s.sum.short}</b>
            </button>
          </li>
        ))}
    </ul>
  )
}
