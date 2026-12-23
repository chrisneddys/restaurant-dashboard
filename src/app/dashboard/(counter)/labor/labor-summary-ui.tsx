"use client"

import { useState, type ReactNode } from "react"
import dynamic from "next/dynamic"
// A block still downloading holds a skeleton's height, not nothing, so the
// page under it does not jump when it lands (2026-11-23).
import { LoadingBlock } from "@/components/counter/surface/loading-block"
import { Section } from "@/components/counter"
import { MoneyPage } from "@/app/dashboard/(counter)/money-ui"
import { BarRows, Button, ButtonRow, Card, ChartKey, StoreCard, StoreCardGrid, Tabs } from "@/components/counter/ui"
import type { LaborSections, LaborWeekStrip, LaborWeekTable } from "@/lib/counter/adapters/labor"
import type { SectionData } from "@/lib/counter/section-data"
import { LaborDecision, LaborFigures } from "./labor-figures-ui"
import type { SectionSources } from "@/lib/counter/adapters/types"
import type { DateRange } from "@/lib/counter/date-range"
import type { LaborSummary } from "@/lib/counter/labor-summary"

/**
 * The Labor page's detail, shared by the desk and the phone and by the group
 * and store pages (mock https://claude.ai/artifact/VVoyXKUEykrCL6MK5K78ms).
 * Every figure, word and bar length arrives from `labor-summary.ts`. Every
 * piece drawn is a shared block (`@/components/counter/ui`): this file only
 * hands them their rows and keeps two pieces of state, the open tab and
 * which two weeks are side by side. There is no stylesheet of its own.
 */

/**
 * Each day's share, the stores side by side, and the cost by role. `show`
 * picks the half a tab draws; left out, all of it is drawn.
 */
export function LaborDetailView({
  s,
  onStore,
  show,
  phone = false,
}: {
  /** The phone stops the days at the last seven, with a button for the rest. */
  phone?: boolean
  s: LaborSummary
  onStore?: (storeId: string) => void
  show?: "days" | "stores"
}) {
  const days = show !== "stores"
  const [allDays, setAllDays] = useState(false)
  const short = phone && s.days.length > 8
  const shownDays = short && !allDays ? s.days.slice(-7) : s.days
  const rest = show !== "days"
  return (
    <div className="cu-stack">
      {days && s.days.length > 0 ? (
        <Card as="section" label="Each day" caption="Each day">
          <ChartKey
            items={[
              { kind: "fill", label: "labor, share of sales" },
              ...(s.dayMarkLabel ? [{ kind: "mark" as const, label: s.dayMarkLabel }] : []),
              ...(s.days.some((d) => d.missing) ? [{ kind: "hatched" as const, label: "labor missing" }] : []),
            ]}
          />
          <BarRows
            cells
            mark={s.dayMark}
            rows={shownDays.map((d) => ({
              key: d.key,
              title: d.dow,
              sub: d.date,
              value: d.share,
              fill: d.fill,
              detail: d.detail,
              tag: d.provisional ? "so far" : d.over ? "over target" : undefined,
              hatched: d.missing && d.fill === 0,
              ariaLabel: d.aria,
            }))}
          />
          {short ? (
            <ButtonRow>
              <Button onClick={() => setAllDays((v) => !v)}>{allDays ? "Show fewer" : `Show all ${s.days.length} days`}</Button>
            </ButtonRow>
          ) : null}
          {s.dayNote ? <p className="cu-note">{s.dayNote}</p> : null}
        </Card>
      ) : null}

      {rest && s.stores.length > 0 ? (
        <StoreCardGrid>
          {s.stores.map((st) => (
            <StoreCard
              key={st.storeId}
              name={st.name}
              status={st.status}
              figures={st.figures}
              onClick={onStore ? () => onStore(st.storeId) : undefined}
            />
          ))}
        </StoreCardGrid>
      ) : null}

      {rest && s.roles.length > 0 ? (
        <Card as="section" label="What labor is made of" caption="What labor is made of">
          <BarRows rows={s.roles.map((r) => ({ key: r.key, title: r.label, value: r.cost, fill: r.fill, detail: r.detail }))} />
          {s.rolesNote ? <p className="cu-note">{s.rolesNote}</p> : null}
        </Card>
      ) : null}
    </div>
  )
}

const LaborWeeksBlock = dynamic(() => import("./labor-weeks-ui").then((m) => m.LaborWeeksBlock), { loading: () => <LoadingBlock /> })
const LaborHoursBlock = dynamic(() => import("./labor-more-ui").then((m) => m.LaborHoursBlock), { loading: () => <LoadingBlock /> })
const LaborPeopleBlock = dynamic(() => import("./labor-more-ui").then((m) => m.LaborPeopleBlock), { loading: () => <LoadingBlock /> })
const LaborClockBlock = dynamic(() => import("./labor-more-ui").then((m) => m.LaborClockBlock), { loading: () => <LoadingBlock /> })
const LaborMinutesBlock = dynamic(() => import("./labor-more-ui").then((m) => m.LaborMinutesBlock), { loading: () => <LoadingBlock /> })

// The full figures for every tab but Summary (#420), loaded when that tab is first opened.
const LaborWeek = dynamic(() => import("./labor-figures-tabs-ui").then((m) => m.LaborWeek), { loading: () => <LoadingBlock /> })
const LaborTrend = dynamic(() => import("./labor-figures-tabs-ui").then((m) => m.LaborTrend), { loading: () => <LoadingBlock /> })
const LaborRoles = dynamic(() => import("./labor-figures-tabs-ui").then((m) => m.LaborRoles), { loading: () => <LoadingBlock /> })
const LaborSchedule = dynamic(() => import("./labor-figures-tabs-ui").then((m) => m.LaborSchedule), { loading: () => <LoadingBlock /> })
const LaborCurve = dynamic(() => import("./labor-figures-tabs-ui").then((m) => m.LaborCurve), { loading: () => <LoadingBlock /> })
const LaborLeaks = dynamic(() => import("./labor-figures-tabs-ui").then((m) => m.LaborLeaks), { loading: () => <LoadingBlock /> })

type LaborTab = "summary" | "weeks" | "stores" | "hours" | "people" | "clock"

/**
 * The full figures that used to sit in one "Every figure" fold under the
 * tabs (#420). Each is optional: a page passes the ones its adapter loads
 * (the phone loads fewer, the store page has no curve and no decision), and
 * each is drawn in the tab it belongs to.
 */
type LaborFigureSections = SectionSources<{
  headline: LaborSections["headline"]
  week: SectionData<LaborWeekStrip | LaborWeekTable>
  schedule: LaborSections["schedule"]
  curve: LaborSections["curve"]
  roles: LaborSections["roles"]
  decision: LaborSections["decision"]
  trend: LaborSections["trend"]
}>

/**
 * The Labor page as six short tabs, in one place so the four pages (desk
 * and phone, group and store) cannot drift apart. The owner found the single
 * scroll too long (2026-11-20), so each tab is one question:
 *
 * - Summary: the sentence (the page's own `lead`) and each day;
 * - Compare weeks: sales against labor week by week, and two weeks side by side;
 * - Stores and roles: the stores side by side and the cost by role;
 * - Hours: the next day hour by hour, people scheduled against forecast orders;
 * - People: each person's published hours and flagged time records;
 * - Time clock: missed punches by store, and early and late minutes.
 *
 * The tab is local state: opening another week or store keeps the reader on
 * the tab they were on. A tab that is not open is not rendered, so its
 * section is not read until it is asked for, and its blocks rise in when it
 * opens (`cu-stack`). Every tab but Summary is loaded when it is first
 * opened (`labor-weeks-ui`, `labor-more-ui`), which keeps the page's first
 * load inside its budget.
 *
 * The full figures each sit at the end of the tab they answer (#420; they
 * were one long fold under the tabs): the head figures and the decision on
 * Summary, the week and the twelve weeks on Compare weeks, the role table on
 * the roles tab, scheduled against actual and the staffing curve on Hours,
 * and the leak ledger on Time clock.
 */
export function LaborDetail({
  lead,
  sections,
  pending,
  onWeek,
  onStore,
  phone = false,
}: {
  /** The page's sentence card, drawn first on the Summary tab. */
  lead: ReactNode
  sections: SectionSources<Pick<LaborSections, "summary" | "weeks" | "hours" | "people" | "clock" | "leaks">> &
    Partial<LaborFigureSections>
  pending: boolean
  /** The phone shell: the full figures are drawn the phone's way (two cells, the short chart, a list). */
  phone?: boolean
  onWeek: (range: DateRange) => void
  /** Given on the all-stores page only; it is what makes the third tab "Stores and roles". */
  onStore?: (storeId: string) => void
}) {
  const [tab, setTab] = useState<LaborTab>("summary")
  // The store pages are the ones with no store cards to open.
  const store = !onStore
  const here = store ? " at this store" : ""
  return (
    <MoneyPage>
      <Tabs
        label="Labor views"
        active={tab}
        onSelect={(k) => setTab(k as LaborTab)}
        items={[
          { key: "summary", label: "Summary" },
          { key: "weeks", label: "Compare weeks" },
          { key: "stores", label: onStore ? "Stores and roles" : "Roles" },
          { key: "hours", label: "Hours" },
          { key: "people", label: "People" },
          { key: "clock", label: "Time clock" },
        ]}
      />
      {tab === "summary" ? (
        <>
          {lead}
          <Section bare title="Each day" data={sections.summary} pending={pending}>
            {(d) => <LaborDetailView s={d} show="days" phone={phone} />}
          </Section>
          {sections.headline ? (
            <Section bare title="The figures" data={sections.headline} pending={pending}>
              {(h) => <LaborFigures h={h} />}
            </Section>
          ) : null}
          {sections.decision ? (
            <Section
              bare={phone}
              fold="closed"
              title="Needs a decision"
              meta={(d) => d.meta}
              data={sections.decision}
              pending={pending}
              askAbout="what needs deciding about the schedule"
            >
              {(d) => <LaborDecision d={d} phone={phone} />}
            </Section>
          ) : null}
        </>
      ) : null}
      {tab === "weeks" ? (
        <>
          <Section bare title="Sales against labor, week by week" data={sections.weeks} pending={pending}>
            {(w) => <LaborWeeksBlock w={w} onWeek={onWeek} />}
          </Section>
          {sections.week && !phone ? (
            <Section
              title="The week, day by day"
              meta={(w) => w.meta}
              data={sections.week}
              pending={pending}
              pad={store ? false : undefined}
              askAbout={store ? "how each day went against its schedule" : "how the week went day by day"}
            >
              {(w) => <LaborWeek w={w} />}
            </Section>
          ) : null}
          {sections.trend && !phone ? (
            <Section
              title="Twelve weeks"
              meta={(t) => t.meta}
              data={sections.trend}
              pending={pending}
              askAbout={`the twelve-week labor trend${here}`}
            >
              {(t) => <LaborTrend t={t} />}
            </Section>
          ) : null}
        </>
      ) : null}
      {tab === "stores" ? (
        <>
          <Section bare title={onStore ? "The stores and the roles" : "The roles"} data={sections.summary} pending={pending}>
            {(d) => <LaborDetailView s={d} show="stores" onStore={onStore} />}
          </Section>
          {sections.roles ? (
            <Section
              title="By role"
              meta={(r) => r.meta}
              data={sections.roles}
              pending={pending}
              pad={phone ? undefined : false}
              askAbout={`which roles carry the hours${store ? " here" : ""}`}
            >
              {(r) => <LaborRoles r={r} phone={phone} />}
            </Section>
          ) : null}
        </>
      ) : null}
      {tab === "hours" ? (
        <>
          <Section bare title="Hours of the day" data={sections.hours} pending={pending}>
            {(h) => <LaborHoursBlock h={h} />}
          </Section>
          {sections.schedule ? (
            <Section
              title={phone ? "Scheduled vs actual" : store ? "Scheduled against actual" : "Scheduled against actual hours"}
              meta={(s) => s.meta}
              data={sections.schedule}
              pending={pending}
              askAbout={store ? "whether this store worked the hours it published" : "whether we worked the hours we published"}
            >
              {(s) => <LaborSchedule s={s} phone={phone} />}
            </Section>
          ) : null}
          {sections.curve && !phone ? (
            <Section
              title="The staffing curve"
              meta={(c) => c.meta}
              data={sections.curve}
              pending={pending}
              askAbout="whether the schedule matches the demand curve"
            >
              {(c) => <LaborCurve c={c} />}
            </Section>
          ) : null}
        </>
      ) : null}
      {tab === "people" ? (
        <Section bare title="People" data={sections.people} pending={pending}>
          {(p) => <LaborPeopleBlock p={p} />}
        </Section>
      ) : null}
      {tab === "clock" ? (
        <>
          <Section bare title="Missed punches" data={sections.clock} pending={pending}>
            {(c) => <LaborClockBlock c={c} />}
          </Section>
          <Section bare title="Early and late minutes" data={sections.leaks} pending={pending}>
            {(l) => <LaborMinutesBlock l={l} />}
          </Section>
          {phone ? null : (
            <Section
              title="Paid outside the schedule"
              meta={(l) => l.meta}
              data={sections.leaks}
              pending={pending}
              pad={store ? undefined : false}
              askAbout={`the hours paid outside the schedule${here}`}
            >
              {(l) => <LaborLeaks l={l} store={store} />}
            </Section>
          )}
        </>
      ) : null}
    </MoneyPage>
  )
}
