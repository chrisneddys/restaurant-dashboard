"use client"

import { MoneyPage } from "@/app/dashboard/(counter)/money-ui"
import { useMemo, useState, useTransition } from "react"
import { PageTabs } from "@/components/counter/ui"
import { AlertsPlainView } from "@/app/dashboard/(counter)/alerts/alerts-plain-ui"
import { safely } from "@/lib/counter/safely"
import { writeCounterParams } from "@/lib/counter/url-state"
import {
  MList,
  Section,
  Tag,
  useCounterTransition,
  type MListRow,
  SubNav,
} from "@/components/counter"
import { PHONE_ALERT_TABS } from "@/lib/counter/nav"
import { readCounterParams } from "@/lib/counter/url-state"
import type { AlertsSections, PhoneAlertRow } from "@/lib/counter/adapters/alerts"
import type { SectionSources } from "@/lib/counter/adapters/types"
import { PHONE_ALERT_ROWS } from "@/lib/counter/alert-filters"
import { CauseLink } from "@/app/dashboard/(counter)/alerts/cause-link"
import { useRouter } from "next/navigation"
import { closeAlertRow } from "@/lib/counter/actions/alert"
import { clearQuestion, useClearAlerts } from "@/lib/counter/use-clear-alerts"

/**
 * Counter Needs-you — "Open right now", the phone (`P.alerts.phone`,
 * `docs/counter/counter-prototype.html:4820`), composed in its order and
 * stopping where it stops:
 *
 *   `.mtitle` / `.msub` → `sec('Open', '3', mlist(3))` →
 *   `sec('Acknowledged', 'last 30 days', mlist(2))`
 *
 * It calls the SAME adapter the desk calls, with the SAME arguments, so no
 * figure here can disagree with the same figure on `/dashboard/alerts`: one
 * inbox, one load, one `SectionData` per section.
 *
 * ## The subtitle is this surface's own N-R2
 *
 * The prototype writes "3 open · 12 acknowledged". Live it reads
 * `77 open · 0 acknowledged`, and the second figure is `status =
 * ACKNOWLEDGED` — never the ten rows carrying an `acknowledgedAt`, every one
 * of which is a DISMISSAL. It is built in the ADAPTER (`phoneHead.sub`), not
 * assembled here out of two counts, because a page that formats its own
 * version of a figure is a second opinion about that figure.
 *
 * ## The second section is "Closed", not "Acknowledged" (N-R18)
 *
 * The prototype titles it `sec('Acknowledged', 'last 30 days', mlist(2))`.
 * Scoped to `status = ACKNOWLEDGED` this database has zero rows, and the
 * section drew its `mlist` shell over them — chosen so that `Empty` would not
 * emit a `.empty` landmark the prototype lacks. What that rendered was a
 * heading over a blank white panel, and the fidelity gate measured it as
 * three rendering differences (an `.mlist` with no children has no grid track
 * and no text). Avoiding the extra landmark did not make the section render.
 *
 * So it holds what is CLOSED — the same rows the desk's median time-to-close
 * is measured over — and the adapter names the population in the meta
 * ("1 dismissal"). N-R2 is untouched: the two figures that could call a
 * dismissal an acknowledgement are the desk strip's cell and the `.msub`
 * above, and both still read `status = ACKNOWLEDGED`, which is still 0.
 * A window with nothing closed in it carries one stated row rather than a
 * blank list. All of that is decided in the adapter; this file prints it.
 *
 * ## The phone is a route, not a breakpoint
 *
 * `src/proxy.ts` rewrites `/dashboard/alerts` to `/m/alerts` on a phone
 * user agent. A screenshot of the desk at 390px photographs the desk squeezed
 * and says nothing about this file.
 *
 * ## What the phone drops, and it is the prototype that drops it
 *
 * | Desk | Phone |
 * |---|---|
 * | the four-cell `.strip` | the `.msub`'s two counts |
 * | two `.filters` rows, eight toggles, a search box | — |
 * | the five-column `tbl` | two `mlist`s, six rows each at most |
 * | the opened-per-day bars | — |
 *
 * The filters are the one worth naming: the desk's two rows write to the URL
 * and this surface has none, but it still reads the same params — a link
 * pressed on a desk and opened on a phone must be the same segment and the
 * same filter, and the adapter applies them either way.
 */

/**
 * ANSWERING AN ALERT FROM THE PHONE.
 *
 * The desk inbox got acknowledge and dismiss; this is the same decision on the
 * surface an owner actually has in their hand when a number moves. The mobile
 * direction for this product is a lean glance-and-do tool, and an inbox you can
 * only glance at is half of that.
 *
 * SAME URL CONTRACT AS THE DESK. `?alert=<id>` selects, and the row is a link
 * rather than a button — which is also what `P.alerts.phone()` does, giving
 * every open row a `go:` destination while ours have been inert since the page
 * was built. So this makes the list MORE like the fixture, not less, and the
 * two surfaces can hand each other a link that means the same thing.
 *
 * Nothing renders until a row is picked, so the page's default composition is
 * untouched and the fidelity baseline holds.
 *
 * `.mbtn`, not `.btn`: this is the phone's button and the only class
 * `counter-components.css` styles in this position. The explanation field the
 * desk offers is deliberately absent — a walk-in is not where anyone types a
 * paragraph, and `acknowledgeAlert` without text is a complete decision
 * (ACKNOWLEDGED rather than EXPLAINED), not a degraded one.
 */
function PhoneAlertDecision({
  alert,
  onDone,
}: {
  alert: PhoneAlertRow
  onDone: () => void
}) {
  const [saving, startSaving] = useTransition()
  const [failed, setFailed] = useState(false)

  const close = (how: "acknowledge" | "dismiss") => {
    setFailed(false)
    startSaving(async () => {
      /*
       * Every alert this row stands for, not just its newest — the row is one
       * CONDITION now (see `buildRows`), and closing one of fourteen behind a
       * folded row would let the queue refill under a reader who thinks they
       * cleared it. One save for all of them, all or nothing.
       */
      const result = await safely(() => closeAlertRow(alert.ids, how))
      if (!result.ok) {
        setFailed(true)
        return
      }
      onDone()
      // No router.refresh(): the save revalidates /m/alerts and Next sends
      // the fresh page back with it.
    })
  }

  return (
    <div className="msec__body">
      <p className="mlede">{alert.title}</p>
      <p className="msub">{alert.detail}</p>
      <CauseLink cause={alert.cause} className="mbtn" />
      <button
        aria-busy={saving || undefined}
        className="mbtn mbtn--primary"
        type="button"
        disabled={saving}
        onClick={() => close("acknowledge")}
      >
        {/*
          * The COUNT, exactly as the desk puts it there. A row reading
          * "14 times since Aug 17" closes fourteen alerts, and the button that
          * does it says so before it is pressed rather than after.
          */}
        {alert.ids.length > 1
            ? `Got it, all ${alert.ids.length}`
            : "Got it"}
      </button>
      <button
        className="mbtn"
        type="button"
        disabled={saving}
        onClick={() => close("dismiss")}
      >
        {alert.ids.length > 1 ? `Dismiss all ${alert.ids.length}` : "Dismiss"}
      </button>
      {failed ? <p className="msub">That did not save.</p> : null}
    </div>
  )
}

/**
 * "Clear all" on the phone — the desk's three steps (ask, confirm, Undo) in
 * `.mbtn` shape. The phone has no filters, so its scope is the store the
 * shell is showing, and the count is the uncapped open total rather than the
 * six rows drawn above it. See `useClearAlerts`.
 */
function PhoneClearAll({
  total,
  critical,
  storeId,
}: {
  total: number
  critical: number
  storeId: string | null
}) {
  const { state, ask, cancel, confirm, undo } = useClearAlerts({ storeId })

  if (total === 0 && (state.step === "idle" || state.step === "confirm")) return null

  return (
    <div className="msec__body">
      {state.step === "idle" ? (
        <button className="mbtn" type="button" onClick={ask}>
          Clear all {total}
        </button>
      ) : state.step === "confirm" ? (
        <>
          <p className="msub">{clearQuestion(total, critical, storeId)}</p>
          <button className="mbtn mbtn--primary" type="button" onClick={confirm}>
            Yes, clear
          </button>
          <button className="mbtn" type="button" onClick={cancel}>
            Cancel
          </button>
        </>
      ) : state.step === "saving" ? (
        <p className="msub">Saving…</p>
      ) : state.step === "cleared" ? (
        <>
          <p className="msub">Cleared {state.ids.length}. They are under Closed.</p>
          <button className="mbtn" type="button" onClick={undo}>
            Undo
          </button>
        </>
      ) : (
        <>
          <p className="msub">That did not save.</p>
          <button className="mbtn" type="button" onClick={cancel}>
            OK
          </button>
        </>
      )}
    </div>
  )
}

export function CounterPhoneAlertsClient({
  params: paramsString,
  today,
  sections,
}: {
  /** The query string as PLAIN TEXT — a `URLSearchParams` loses its prototype crossing the RSC boundary. */
  params: string
  today: Date
  sections: SectionSources<AlertsSections>
}) {
  const params = useMemo(() => new URLSearchParams(paramsString), [paramsString])
  // Read for the same reason `/m/decisions` reads `?day=`: the params this
  // page was rendered for are the params the adapter was asked with, and
  // reading them here is what proves the two agree.
  const counterParams = useMemo(() => readCounterParams(params, today), [params, today])

  /*
   * This page owns no `push` of its own — the date sheet and the store picker
   * are `PhoneShell`'s, and there is no filter row on this surface. `pending`
   * is that same transition, threaded to every `<Section>` below so a store
   * change reads as `stale` rather than a blank `loading.tsx`.
   */
  const { pending } = useCounterTransition()

  // The same key the desk inbox uses. See `listRow`.
  const selectedAlert = params.get("alert")
  const router = useRouter()
  // Opening or closing one alert keeps the picked store and filters: without
  // them the next "Clear all" cleared every store.
  const alertHref = (id: string | null) => {
    const qs = writeCounterParams(params, { alert: id }).toString()
    return qs ? `/m/alerts?${qs}` : "/m/alerts"
  }

  return (
    /*
     * A FRAGMENT. `.ct-root.ct-phone`, `.mtop` and `.mscroll` are
     * `src/app/(mobile)/m/(counter)/layout.tsx`'s. What is rendered here is
     * what goes INSIDE `.mscroll`.
     */
    <>
      {/* The design's `VIEWS` bar, first inside `.mscroll` — which is exactly
          where `phoneFor()` puts a `.seg`. Same destinations as the desk's,
          on `/m` paths. */}
      <SubNav items={PHONE_ALERT_TABS} label="Alerts" />

      {/* The store is not in this sub: `.mtop`'s `.st` is already showing it,
          one element up. What IS here is the pair of counts — see the file
          note on N-R2. */}
      <Section bare title="Alerts" data={sections.phoneHead} pending={pending}>
        {(h) => (
          <div>
            <h2 className="mtitle">{h.title}</h2>
            <p className="msub">{h.sub}</p>
          </div>
        )}
      </Section>

      {/* The page made plain, the same block the desk renders (mock
          https://claude.ai/artifact/Sr98ngzuijqUUhPbJNJAv4). The lists are
          in their own tabs; picking an alert opens the Alerts tab. */}
      <MoneyPage>
      <PageTabs
        label="Alert views"
        initial={selectedAlert !== null ? "alerts" : undefined}
        tabs={[
          {
            key: "summary",
            label: "Summary",
            content: (
              <>
                <Section bare title="Alerts in a sentence" data={sections.plain} pending={pending}>
                  {(p) => (
                    <AlertsPlainView
                      p={p}
                      onOpen={(id) => {
                        router.push(alertHref(id), { scroll: false })
                      }}
                    />
                  )}
                </Section>
              </>
            ),
          },
          {
            key: "alerts",
            label: "Alerts",
            content: (
              <>
                <Section title="Open" meta={(l) => l.meta} data={sections.phoneOpen} pending={pending}>
                  {(l) => (
                    <>
                      <AlertList rows={l.rows} hrefOf={alertHref} selected={selectedAlert} />
                      {(() => {
                        const picked = l.rows.find((r) => r.closable && r.id === selectedAlert)
                        return picked ? (
                          <PhoneAlertDecision
                            alert={picked}
                            onDone={() => router.push(alertHref(null), { scroll: false })}
                          />
                        ) : null
                      })()}
                      {l.clearable ? (
                        <PhoneClearAll
                          total={l.clearable.total}
                          critical={l.clearable.critical}
                          storeId={counterParams.storeId}
                        />
                      ) : null}
                    </>
                  )}
                </Section>

                {/* What is no longer open, never a blank panel. See the file note. */}
              </>
            ),
          },
          {
            key: "history",
            label: "History",
            content: (
              <>
                <Section
                  title="Closed"
                  meta={(l) => l.meta}
                  data={sections.phoneClosed}
                  pending={pending}
                >
                  {(l) => <AlertList rows={l.rows} hrefOf={alertHref} selected={null} />}
                </Section>
              </>
            ),
          },
        ]}
      />
      </MoneyPage>
    </>
  )
}

/** The first few rows, and "Show all" for the rest. A picked row past them opens the list. */
function AlertList({
  rows,
  hrefOf,
  selected,
}: {
  rows: PhoneAlertRow[]
  hrefOf: (id: string) => string
  selected: string | null
}) {
  const [all, setAll] = useState(false)
  const open = all || rows.findIndex((r) => r.id === selected && selected !== null) >= PHONE_ALERT_ROWS
  return (
    <>
      <MList rows={(open ? rows : rows.slice(0, PHONE_ALERT_ROWS)).map((r) => listRow(r, hrefOf))} />
      {rows.length > PHONE_ALERT_ROWS && !open ? (
        <button className="mbtn" type="button" onClick={() => setAll(true)}>
          Show all {rows.length}
        </button>
      ) : null}
    </>
  )
}

/**
 * `PhoneAlertRow` in `.mli` shape.
 *
 * Every string on the row — the title, the "Anomalies · 1d ago" detail, the
 * severity word — is the ADAPTER's, built beside the desk's own rows so
 * neither surface can round or relabel what the other prints. The only thing
 * decided here is that the severity word is wrapped in a `Tag`, because a
 * component cannot be built in a `.ts` adapter and because `Tag` is where the
 * `.mtag` tone classes live and nowhere else.
 *
 * No `href`: there is no per-alert page, and `.mli.is-link` is set from `href`
 * alone, so a row without one cannot advertise a tap that does nothing.
 *
 * A row with no `severityLabel` gets no `.mtag` at all. That is the stated row
 * a closed list carries when nothing has closed (N-R18) — a sentence, not an
 * alert — and giving it an "Info" pill would file it as the mildest of five
 * alerts rather than as the absence of any.
 */
function listRow(r: PhoneAlertRow, hrefOf: (id: string) => string): MListRow {
  return {
    key: r.key,
    title: r.title,
    detail: r.detail,
    value: r.severityLabel ? <Tag tone={r.severityTone}>{r.severityLabel}</Tag> : null,
    /*
     * A DESTINATION ON THE ROWS THAT CAN BE ANSWERED.
     *
     * `P.alerts.phone()` gives every open row a `go:`; ours have been inert
     * since the page was built, because the prototype's destination was a
     * page this product did not have. `?alert=` is one it does have — the
     * same key the desk inbox selects with, beside the store and filters the
     * page already carries — so the row now opens the
     * decision below it, and a link copied from either surface means the
     * same thing on the other.
     */
    href: r.closable ? hrefOf(r.id) : undefined,
  }
}
