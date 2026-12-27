"use client"

import { useEffect, useState, useTransition } from "react"
import { signOutToLogin } from "@/components/counter/shell/sign-out"
import {
  Note,
  PageHead,
  Section,
  Table,
  toneStyle,
  useCounterTransition,
  usePageChrome,
  ThemeRow,
  type Column,
} from "@/components/counter"
import { PageTabs } from "@/components/counter/ui"
import {
  saveNewPassword,
  saveNotificationPreferences,
  saveTimezone,
} from "@/lib/counter/actions/settings"
import { safely, sentence } from "@/lib/counter/safely"
import { NOTIFICATION_SWITCHES, zoneWords } from "@/lib/counter/settings-words"
import type { SectionSources } from "@/lib/counter/adapters/types"
import type {
  SettingsAccount,
  SettingsNotifications,
  SettingsSections,
} from "@/lib/counter/adapters/settings"

/**
 * Settings — `P.settings`.
 *
 * No device list: JWT, no session table, so nothing could be ended. Invites are
 * sent from People. See the adapter.
 */
const TEAM_COLUMNS: Column[] = [
  { key: "person", label: "Person" },
  { key: "email", label: "Email" },
  { key: "role", label: "Role" },
  { key: "timezone", label: "Timezone" },
  { key: "stores", label: "Stores owned", numeric: true },
  { key: "you", label: "", srLabel: "You" },
]

/**
 * The timezone and the password — the two things the editorial settings could
 * change and this page must not lose. A page that reports the owner's clock is
 * three hours out and offers no way to set it would be half a page.
 */
function AccountControls({ data }: { data: SettingsAccount }) {
  const editable = data.editable
  const [zone, setZone] = useState(editable?.timezone ?? "")
  const [saving, startSaving] = useTransition()
  // The OUTCOME travels with the text. Held as a string alone, "Saved." and
  // "Could not save: …" landed in the same neutral note and a reader could not
  // tell which had happened.
  const [zoneSaid, setZoneSaid] = useState<{ ok: boolean; text: string } | null>(null)

  const [open, setOpen] = useState(false)
  const [current, setCurrent] = useState("")
  const [next, setNext] = useState("")
  const [confirm, setConfirm] = useState("")
  const [pwSaid, setPwSaid] = useState<string | null>(null)

  useEffect(() => {
    setZone(editable?.timezone ?? "")
  }, [editable?.timezone])

  if (editable === null) return null

  function changeZone(value: string) {
    setZone(value)
    setZoneSaid(null)
    startSaving(async () => {
      const result = await safely(() => saveTimezone({ name: editable!.name, timezone: value }))
      setZoneSaid({ ok: result.ok, text: result.ok ? "Saved." : `Could not save: ${sentence(result.error)}` })
      if (!result.ok) setZone(editable!.timezone)
    })
  }

  function submitPassword() {
    setPwSaid(null)
    startSaving(async () => {
      const result = await safely(() => saveNewPassword({
        currentPassword: current,
        newPassword: next,
        confirmPassword: confirm,
      }))
      if (result.ok) {
        setCurrent("")
        setNext("")
        setConfirm("")
        setOpen(false)
        setPwSaid("Password changed.")
        return
      }
      setPwSaid(result.error)
    })
  }

  return (
    <>
      <div className="setrow">
        <div className="tx">
          <b>Timezone</b>
          <span>Decides when your day starts and ends</span>
        </div>
        <select
          className="inp"
          aria-label="Your timezone"
          value={zone}
          disabled={saving}
          onChange={(e) => changeZone(e.target.value)}
        >
          {(data.timezoneChoices.includes(zone)
            ? data.timezoneChoices
            : [zone, ...data.timezoneChoices]
          ).map((tz) => (
            <option key={tz} value={tz}>
              {zoneWords(tz)}
            </option>
          ))}
        </select>
      </div>

      <div className="setrow">
        <div className="tx">
          <b>Password</b>
          <span>{pwSaid ?? "Eight characters or more"}</span>
        </div>
        <button className="btn" type="button" onClick={() => setOpen((v) => !v)}>
          {open ? "Cancel" : "Change"}
        </button>
      </div>

      {open ? (
        <div className="setrow" style={{ display: "grid", gap: 8 }}>
          <input
            className="inp"
            type="password"
            aria-label="Current password"
            placeholder="Current password"
            value={current}
            onChange={(e) => setCurrent(e.target.value)}
          />
          <input
            className="inp"
            type="password"
            aria-label="New password"
            placeholder="New password"
            value={next}
            onChange={(e) => setNext(e.target.value)}
          />
          <input
            className="inp"
            type="password"
            aria-label="Confirm new password"
            placeholder="Confirm new password"
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
          />
          <div className="btnrow">
            <button aria-busy={saving || undefined}
              className="btn btn--primary"
              type="button"
              disabled={saving}
              onClick={submitPassword}
            >
              Change the password
            </button>
          </div>
        </div>
      ) : null}

      {zoneSaid !== null ? (
        <Note live tone={zoneSaid.ok ? "good" : "bad"}>
          {zoneSaid.text}
        </Note>
      ) : null}
    </>
  )
}

function Notifications({ data }: { data: SettingsNotifications }) {
  const [state, setState] = useState({
    invoices: data.invoices,
    weekly: data.weekly,
    anomaly: data.anomaly,
  })
  const [saving, startSaving] = useTransition()
  const [problem, setProblem] = useState<string | null>(null)

  // The server is the truth: if a section re-resolves, take its answer over
  // whatever this component was holding.
  useEffect(() => {
    setState({ invoices: data.invoices, weekly: data.weekly, anomaly: data.anomaly })
  }, [data.invoices, data.weekly, data.anomaly])

  function toggle(key: "invoices" | "weekly" | "anomaly") {
    const next = { ...state, [key]: !state[key] }
    setState(next)
    setProblem(null)
    startSaving(async () => {
      const result = await safely(() => saveNotificationPreferences(next))
      if (!result.ok) {
        setProblem(result.error)
        setState(state)
      }
    })
  }

  return (
    <>
      {NOTIFICATION_SWITCHES.map((t) => (
        <div className="setrow" key={t.key}>
          <div className="tx">
            <b>{t.label}</b>
            <span>{t.detail}</span>
          </div>
          <button
            className="sw"
            type="button"
            aria-pressed={state[t.key]}
            aria-label={t.label}
            disabled={saving}
            onClick={() => toggle(t.key)}
          >
            <i />
          </button>
        </div>
      ))}
      <Note live tone={problem === null ? undefined : "bad"}>
        {problem === null ? data.note : `Could not save: ${problem}.`}
      </Note>
    </>
  )
}

export function CounterSettingsClient({
  sections,
}: {
  sections: SectionSources<SettingsSections>
}) {
  usePageChrome({
    leaf: "Settings",
    askSuggestions: ["Who can see this account?", "What timezone am I set to?"],
  })
  const { pending } = useCounterTransition()

  return (
    <>
      <PageHead title="Settings" sub="Account, notifications, preferences" />

      <PageTabs
        label="Settings views"
        tabs={[
          {
            key: "account",
            label: "Account",
            content: (
              <>
                <Section title="Account" meta={(a) => a.meta} data={sections.account} pending={pending}>
                  {(a) => (
                    <>
                      {/* `P.settings`' Account is SETROWS, not a `.kv` — see
                          `SettingRow`. The two that carry a control (the timezone
                          select, the password button) are `AccountControls` below. */}
                      {a.rows.map((r) => (
                        <div className="setrow" key={r.label}>
                          <div className="tx">
                            <b>{r.label}</b>
                            <span>{r.detail}</span>
                          </div>
                          <span className="mono" style={toneStyle(r.tone)}>
                            {r.value}
                          </span>
                        </div>
                      ))}
                      <AccountControls data={a} />
                      {a.clockWarning !== null ? (
                        <Note>
                          {a.clockWarning}
                        </Note>
                      ) : null}
                    </>
                  )}
                </Section>

                <Section
                  title="Who can see this"
                  meta={(t) => t.meta}
                  data={sections.team}
                  pending={pending}
                  pad={false}
                  askAbout="who can see this account"
                >
                  {(t) => (
                    <>
                      <Table columns={TEAM_COLUMNS} rows={t.rows} />
                      {/* `P.settings` closes Team with a real `.sec__body` under the
                          table — it holds the invite buttons there, and the note. We
                          have the note; the buttons are declared in the manifest. */}
                      <div className="sec__body">
                        <Note bare>
                          {t.note}
                        </Note>
                      </div>
                    </>
                  )}
                </Section>
              </>
            ),
          },
          {
            key: "notifications",
            label: "Notifications",
            content: (
              <>
                <Section
                  title="Notifications"
                  meta={(n) => n.meta}
                  data={sections.notifications}
                  pending={pending}
                >
                  {(n) => <Notifications data={n} />}
                </Section>
              </>
            ),
          },
          {
            key: "signins",
            label: "Sign-ins",
            content: (
              <>
                <Section
                  title="Where sign-ins came from"
                  meta={(s) => s.meta}
                  data={sections.signins}
                  pending={pending}
                  askAbout="who has signed in recently"
                >
                  {(s) => (
                    <>
                      {/* `P.settings`' Sessions panel is setrows, one device a line.
                          Ours are the same rows read off the log — see the adapter for
                          why a live session list is not available. */}
                      {s.rows.map((r) => (
                        <div className="setrow" key={r.label}>
                          <div className="tx">
                            <b>{r.label}</b>
                            <span>{r.detail}</span>
                          </div>
                          <span className="mono">{r.value}</span>
                        </div>
                      ))}
                      {/* `P.settings`' Sessions panel closes with a `.btnrow` holding
                          "Sign out everywhere", then its note — this is that row, in
                          that position, holding the one of the two the product can
                          honour.

                          NOT "Sign out everywhere". Auth is `strategy: "jwt"` with no
                          session table, so there is no way to revoke a token this
                          browser is not holding, and a button that claimed to would be
                          lying about a security control — the same reason the manifest
                          declares "End" absent on every row above. Signing out HERE is
                          a cookie and needs none of that. The manifest's absence entry
                          is narrowed by one rather than deleted. */}
                      <div className="btnrow" style={{ marginTop: 12 }}>
                        <button
                          className="btn"
                          type="button"
                          onClick={() => void signOutToLogin()}
                        >
                          Sign out
                        </button>
                      </div>
                      <Note>
                        {s.note}
                      </Note>
                    </>
                  )}
                </Section>
              </>
            ),
          },
          {
            key: "look",
            label: "Look",
            content: (
              <>
                <Section
                  title="Appearance"
                  meta={() => "kept in this browser"}
                  data={sections.account}
                  pending={pending}
                >
                  {() => <ThemeRow />}
                </Section>
              </>
            ),
          },
        ]}
      />

    </>
  )
}
