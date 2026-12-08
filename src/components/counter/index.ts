/**
 * The Counter public surface.
 *
 * A page imports from here and nowhere deeper. Note the deliberate omission:
 * `state/` is NOT re-exported. Those five components are the implementation of
 * note 22 — states live in the builders — and a page that reached one directly
 * would be re-implementing state handling, which is exactly what this design
 * exists to prevent. `tests/components/counter/boundary.test.ts` enforces it.
 */
export { Section } from "./surface/section"
export { RevealOrder, RevealOrderContext, createRevealChain, revealKeyFor, type RevealChain } from "./surface/reveal-order"
export { LoadingBlock } from "./surface/loading-block"
export { Strip } from "./surface/strip"
export { Chart, type ChartProps, type ChartSeries } from "./surface/chart"
export { Figure, type FigureProps, type DeltaTone } from "./surface/figure"
export { Bullet } from "./surface/bullet"
export { Spark } from "./surface/spark"
export { Table, type Column, type Row, type Cell, type CellObject } from "./surface/table"
export { Queue, type QueueItem } from "./surface/queue"
export { Kv, type KvRow } from "./surface/kv"
/* `toneStyle` travels with `Tone` because a page that has a tone and no way to
   render it re-derives `var(--${tone})` by hand, which is the unchecked string
   `tone.ts` exists to remove. */
export { type Tone, toneStyle } from "./surface/tone"
export { Meter } from "./surface/meter"
export { CostBar, type CostBand } from "./surface/cost-bar"
export { RowLine } from "./surface/row-line"
export { RankBars, type RankBar } from "./surface/rank-bars"
export { Matrix, type MatrixPoint, type MatrixSpec, type MenuQuadrant } from "./surface/matrix"
export { Donut, type DonutProps, type DonutSlice } from "./surface/donut"
export { MoneyLines, type MoneyLine } from "./surface/money-lines"
export { Cascade, type CascadeLead, type CascadeStart, type CascadeCut, type CascadeEnd } from "./surface/cascade"
export { Caret } from "./surface/caret"
export { Drill } from "./surface/drill"
export { GapBar, type GapCause, type GapResidual, type GapTone } from "./surface/gap-bar"
export { ChannelRows, type ChannelRow } from "./surface/channel-rows"
export { StoreCards, stageLabel, type StoreCard, type TradingStore, type PreOpenStore } from "./surface/store-cards"
export { StoreRows } from "./surface/store-rows"
export { Toast, type ToastTone } from "./surface/toast"
export { Dispatch, type DispatchItem } from "./surface/dispatch"
export { HeadBlock, LeadFigure, type HeadFigure } from "./surface/head-block"
export { Say } from "./surface/say"
export {
  WelcomeLine,
  greetingFor,
  welcomeNext,
  welcomeHoldMs,
  DOOR_WIPE_MS,
  WELCOME_TYPE_DELAY_MS,
} from "./surface/welcome-line"
export { FloorMeter } from "./surface/floor-meter"
export { Stars } from "./surface/stars"
export { Note } from "./surface/note"
export { Lede } from "./surface/lede"
export { Moving, type MovingCell } from "./surface/moving"
export { AskGlyph } from "./surface/ask-glyph"
export { WeekTable, type WeekRow, type WeekTableProps } from "./surface/week-table"
export { Filters, Toggles, type FilterToggle } from "./surface/filters"
export { SearchGlyph } from "./surface/search-glyph"
export { MathLines, type MathRow } from "./surface/math-line"
export { Briefing, type BriefingLine } from "./surface/briefing"
export { Dots } from "./surface/dots"
export { MenuPhoto } from "./surface/menu-photo"
export { Tag, StatusPill, type TagTone, type PillSeverity } from "./surface/tag"
export { WeekPicker, type WeekDay } from "./surface/week-picker"
/* The labour week's own strip. Same two classes as `WeekPicker`, deliberately
   not the same component — see its docblock (L-R15). */
export { WeekStrip, type WeekStripDay } from "./surface/week-strip"
export { Record, type RecordMark } from "./surface/record"
/* The week ahead's three. `Attribution` draws the TreeSHAP waterfall that
   `ml/models/attribution.py` has been writing since 2026-08-19 with nothing to
   display it; `RunOut` is the section the prototype never had. */
export {
  Attribution,
  Sureness,
  Provenance,
  type AttributionProps,
  type AttributionGroup,
} from "./surface/attribution"
export { RunOut, RunOutKey, type RunOutBarRow } from "./surface/run-out"
/* The route-level failure, for an `error.tsx`. Reuses `Failed` so a route
   failure and a section failure cannot look like two different things. */
export { RouteFailed } from "./surface/route-failed"

/*
 * The Ask surface is NOT re-exported here. It lives behind its own entry
 * point, `@/components/counter/ask`.
 *
 * `ask-surface.tsx` reaches `@/lib/counter/use-ask`, which imports `useChat`
 * from `@ai-sdk/react` and `DefaultChatTransport` from `ai`. A barrel is one
 * module graph and this one is imported by ~100 files, so while those exports
 * sat here every Counter route shipped the AI SDK for a component only three
 * pages render. Measured before the split: `/m/alerts` and `/dashboard/alerts`
 * within 2.6 KB of each other at ~344 KB gzipped, and every `/m/**` route
 * ~1.8x its budget.
 *
 * The three pages that render one import from `@/components/counter/ask`;
 * everything else gets ⌘K through `AppShell`, which loads it on demand.
 */

export { AppShell, EntryItem } from "./shell/app-shell"
export { PhoneShell } from "./shell/phone-shell"
export { usePageChrome, type PageChrome } from "./shell/page-chrome"
export { useCounterTransition, type CounterTransition } from "./shell/counter-transition"
export { Rail, type RailUser } from "./shell/rail"
export { PageHead, PAGE_TITLE_ID } from "./shell/page-head"
/* `.seg` as page chrome — the prototype's `viewTabs()`, with real routes
   behind it. `MONITORING_TABS` is the one group that uses it today. */
export { SubNav } from "./shell/sub-nav"
export { SyncChip, syncAgo, type SyncState } from "./shell/sync-chip"
export { Calendar } from "./shell/calendar"
export { RangeWeeks } from "./shell/range-weeks"
export { Logo } from "./shell/logo"
export { StoreSwitcher, STAGE_TAG, type SwitchableStore } from "./shell/store-switcher"
export { DateControl, type DateControlProps } from "./shell/date-control"
export { Topbar } from "./shell/topbar"

/* The phone's own three. `.mhead`, `.mstrip` and `.mlist` had no emitter
   anywhere in this tree until Phase C task 4; the phone surface was 0 of 51
   landmarks and could not move without them. */
export { MHead } from "./shell/m-head"
export { MStrip } from "./shell/m-strip"
export { MList, type MListRow } from "./shell/m-list"

/* The phone's top chrome. `.mtop` sits OUTSIDE `.mscroll` and so outside the
   fidelity surface, which is exactly why it was the last thing on this page to
   be built — and why a phone-only reader could not change the store, the range
   or the comparison until it was. */
export { MTop, type MTopProps } from "./shell/m-top"
/* The phone's bottom bar. Mounted by `src/app/(mobile)/m/layout.tsx` for every
   `/m` route rather than by `PhoneShell`, because it belongs to the routes
   still on the editorial design too. */
export { MTabs } from "./shell/m-tabs"
export { useOnPhone, useSurfaceHref } from "./shell/use-surface"
export { MDateSheet, type MDateSheetProps } from "./shell/m-date-sheet"
export { PhoneSheet } from "./shell/phone-sheet"
export { StoreBar, StoreBarStores, StoreNames, type StoreBarFigure, type StoreBarProps } from "./shell/store-bar"
export { ModalDialog } from "./modal-dialog"

export { useEntry, ENTRY_STAGGER_MS, ENTRY_DURATION_MS, ENTRY_TOTAL_MS } from "./motion/use-entry"
export { useCountUp, COUNT_UP_MS } from "./motion/use-count-up"
export { CountUp, Arriving, type Arrival } from "./motion/count-up"
export { useTypewriter, TYPE_CHAR_MS } from "./motion/use-typewriter"
export { useChanged, CHANGED_MS } from "./motion/use-changed"
export { useFreshKeys, FRESH_MS } from "./motion/use-fresh-keys"
export { useFlip, FLIP_MS } from "./motion/use-flip"
export { useChartDraw, LINE_DRAW_MS, BAR_STAGGER_MS } from "./motion/use-chart-draw"
export { useReducedMotion } from "./motion/use-reduced-motion"

export { CounterThemeProvider, useCounterTheme, themeNoFlashScript } from "./theme-provider"
export { ThemeToggle, ThemeRow } from "./theme-toggle"
