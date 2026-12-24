"use client"

import { useCallback, useId, useMemo, useState, type KeyboardEvent } from "react"
import { Calendar, FileText, Receipt, Search, Store as StoreGlyph, Truck, User, type LucideIcon } from "lucide-react"
import { IntentLink } from "@/components/counter/shell/intent-link"
import { NAV_ICONS } from "@/components/counter/shell/nav-icons"
import type { SwitchableStore } from "@/components/counter/shell/store-switcher"
import { CneMark } from "@/components/counter/brand/cne-mark"
import { MENU_PRESETS, type PresetId, type RangeId } from "@/lib/counter/date-range"
import { visibleNavGroups } from "@/lib/counter/nav-access"
import { useFind } from "@/lib/counter/use-find"

/**
 * WHAT THE TYPED WORDS COULD OPEN, above the ask box while someone types.
 *
 * The first row is always the question itself and is the marked one, so Enter
 * asks. The marked row is a record or page instead only when what was typed IS
 * its number or its name: "396436" then Enter opens that invoice.
 */
export interface MatchRow {
  key: string
  label: string
  hint: string
  icon: LucideIcon | null
  href?: string
  onSelect?: () => void
}

const FOUND_ICONS: Record<string, LucideIcon> = { Vendors: Truck, Invoices: FileText, People: User, Orders: Receipt }
const MAX_FOUND = 6
const MAX_OTHER = 3
/** Longer than this is a sentence, not a name to look up. */
const MAX_NAME = 60

const fold = (s: string) => s.toLowerCase().replace(/#/g, "").replace(/\s+/g, " ").trim()

/** Typed text that names a row outright: its title, or the number after its "#". */
function names(row: MatchRow, q: string): boolean {
  const at = row.label.indexOf("#")
  return fold(row.label) === q || (at >= 0 && fold(row.label.slice(at)) === q)
}

export function useAskMatches({
  typed,
  on,
  isDeveloper,
  stores,
  onSelectStore,
  presetId,
  onSelectPreset,
  onAsk,
  onLeave,
}: {
  typed: string
  on: boolean
  isDeveloper?: boolean
  stores?: SwitchableStore[]
  onSelectStore?: (id: string | null) => void
  presetId?: RangeId
  onSelectPreset?: (id: PresetId) => void
  onAsk: (question: string) => void
  /** A row that opens something was chosen. */
  onLeave: () => void
}) {
  const listId = useId()
  const q = fold(typed)
  const looking = on && q.length >= 2 && typed.length <= MAX_NAME && !typed.includes("\n") && !typed.startsWith("/")
  const found = useFind(typed, looking)

  const rows = useMemo<MatchRow[]>(() => {
    if (!looking) return []
    // Rows found for earlier letters would open the wrong thing.
    const records =
      found.state === "done"
        ? found.groups.flatMap((g) =>
            g.rows.map((r) => ({
              key: r.key,
              label: r.title,
              hint: [r.sub, r.end].filter(Boolean).join(" · "),
              icon: FOUND_ICONS[g.title] ?? Search,
              href: r.href,
            })),
          )
        : []
    const hit = (label: string) => fold(label).includes(q)
    const pages = visibleNavGroups(isDeveloper)
      .flatMap((g) => g.items)
      .filter((i) => hit(i.label))
      .map((i) => ({ key: `go:${i.id}`, label: i.label, hint: "Page", icon: NAV_ICONS[i.icon] ?? null, href: i.href }))
    const shops =
      stores && stores.length > 0 && onSelectStore
        ? [{ id: null as string | null, name: "All stores" }, ...stores]
            .filter((s) => hit(s.name))
            .map((s) => ({
              key: `store:${s.id ?? "all"}`,
              label: s.name,
              hint: "Switch store",
              icon: StoreGlyph,
              onSelect: () => onSelectStore(s.id),
            }))
        : []
    const ranges = onSelectPreset
      ? MENU_PRESETS.filter((p) => hit(p.name)).map((p) => ({
          key: `range:${p.id}`,
          label: p.name,
          hint: p.id === presetId ? "Showing now" : "Change the dates",
          icon: Calendar,
          onSelect: () => onSelectPreset(p.id),
        }))
      : []
    // The row that was named outright comes first and is not lost to the cap.
    const all = [...records.slice(0, MAX_FOUND), ...pages.slice(0, MAX_OTHER), ...shops.slice(0, MAX_OTHER), ...ranges.slice(0, MAX_OTHER)]
    return all.sort((a, b) => Number(names(b, q)) - Number(names(a, q)))
  }, [looking, found, q, isDeveloper, stores, onSelectStore, presetId, onSelectPreset])

  // The mark belongs to the words it was moved under; new words start over.
  const [moved, setMoved] = useState<{ q: string; at: number } | null>(null)
  const start = rows.length > 0 && names(rows[0], q) ? 1 : 0
  const size = rows.length + 1
  const at = moved?.q === q ? ((moved.at % size) + size) % size : start
  const open = looking && (rows.length > 0 || found.state === "failed")

  const pick = useCallback(
    (row: MatchRow) => {
      row.onSelect?.()
      onLeave()
    },
    [onLeave],
  )

  /** For the box: true when the press was this list's. */
  const onKeys = (e: KeyboardEvent<HTMLElement>): boolean => {
    if (!open) return false
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault()
      setMoved({ q, at: at + (e.key === "ArrowDown" ? 1 : -1) })
      return true
    }
    if (e.key === "Enter" && !e.shiftKey && at > 0) {
      e.preventDefault()
      // A link is pressed, not followed by hand, so it opens as a tap would.
      document.getElementById(`${listId}-${at}`)?.click()
      return true
    }
    return false
  }

  return {
    open,
    rows,
    at,
    listId,
    failed: found.state === "failed",
    typed: typed.trim(),
    onKeys,
    pick,
    ask: onAsk,
    listbox: open ? { id: listId, active: `${listId}-${at}` } : null,
  }
}

export function AskMatches({ m }: { m: ReturnType<typeof useAskMatches> }) {
  if (!m.open) return null
  return (
    <div className="askm">
      <div role="listbox" id={m.listId} aria-label="Ask, or open a match">
        <button
          type="button"
          role="option"
          tabIndex={-1}
          id={`${m.listId}-0`}
          aria-selected={m.at === 0}
          className={`askm__row${m.at === 0 ? " is-on" : ""}`}
          onClick={() => m.ask(m.typed)}
        >
          <CneMark height={16} />
          <b>{m.typed}</b>
          <span>Ask</span>
        </button>
        {m.rows.map((r, i) => {
          const n = i + 1
          const Icon = r.icon
          const props = {
            role: "option",
            tabIndex: -1,
            id: `${m.listId}-${n}`,
            "aria-selected": m.at === n,
            className: `askm__row${m.at === n ? " is-on" : ""}`,
            onClick: () => m.pick(r),
          } as const
          const body = (
            <>
              {Icon ? <Icon aria-hidden="true" /> : null}
              <b>{r.label}</b>
              <span>{r.hint}</span>
            </>
          )
          return r.href ? (
            <IntentLink key={r.key} href={r.href} {...props}>
              {body}
            </IntentLink>
          ) : (
            <button type="button" key={r.key} {...props}>
              {body}
            </button>
          )
        })}
      </div>
      {m.failed ? <p className="askm__note">Couldn’t search just now. You can still ask.</p> : null}
    </div>
  )
}
