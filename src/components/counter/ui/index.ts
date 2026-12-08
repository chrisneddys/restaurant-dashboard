/**
 * The shared blocks: one component per everyday block, the same on the desk
 * and the phone.
 *
 * Each block lays itself out from its OWN width (CSS container queries in
 * `src/styles/counter-ui.css`), not the screen's, so the same markup is
 * right in a desk column, a phone page or a side panel. Styling reads only
 * the Counter tokens, so a new look (Counter 2) is a token change.
 *
 * A separate entry point from `@/components/counter` because two names
 * (`StoreCard`, `Status`-like pills) already exist there with older
 * meanings; pages move to these one at a time and the old ones are deleted
 * when nothing uses them. Every block is shown at desk and phone width on
 * /dashboard/blocks.
 */
export { Answer } from "./answer"
export { BigNumber, BigNumbers, type BigNumberProps, type Vs, type VsTone } from "./big-number"
export { Status, Statuses, type StatusTone } from "./status"
export { Button, ButtonLink, ButtonRow, type ButtonVariant } from "./button"
export { Card } from "./card"
export { StoreCard, StoreCardGrid, type StoreCardProps } from "./store-card"
export { Rows, type RowsColumn, type RowSlot } from "./rows"
export { NeedsYou, NeedsYouList, NeedsYouItem, Notice, type NeedsYouGroup } from "./needs-you"
export { Tabs, type TabItem } from "./tabs"
export { HomeList, HomeLine, SureTag } from "./home-list"
export { PageTabs, openTab, type PageTab } from "./page-tabs"
export { Fold, openFold } from "./fold"
export { Tile, Tiles, type TileTone } from "./tile"
export { WeekBars, type WeekBar } from "./week-bars"
export { useAct, useLeaving, actMarks, DONE_MS, type ActResult, type ActState } from "./act"
export { Freshness, freshTime } from "./freshness"
export { ChartKey, type ChartKeyItem } from "./chart-key"
export { BarRows, type BarRow } from "./bar-rows"
export { SplitBars, type SplitBar } from "./split-bars"
export { Compare, type CompareRow, type CompareOption } from "./compare"
export { Grip } from "./grip"
export { ServiceMark, SERVICE_MARKS, type ServiceMarkId } from "./service-mark"
export { menuKeys, menuTrigger, radioKeys, tabKeys } from "./keys"
export { useDragReorder } from "@/components/counter/motion/use-drag-reorder"
