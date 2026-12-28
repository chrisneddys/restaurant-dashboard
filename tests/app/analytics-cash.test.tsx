// @vitest-environment jsdom
import { fireEvent, render, screen, within } from "@testing-library/react"
import { expect, it, vi } from "vitest"

vi.mock("@/styles/counter-cash.css", () => ({}))
vi.mock("@/styles/counter-checks-kit.css", () => ({}))
vi.mock("next/navigation", () => ({ usePathname: () => "/dashboard/analytics" }))

import { CashPanel } from "@/app/dashboard/(counter)/analytics/cash-ui"
import { buildCashView } from "@/lib/counter/cash-days"

const row = (day: string, net: number) => ({ storeId: "a", day, net, lost: 0, tax: 0, paidIn: 0, paidOut: 0 })
const v = buildCashView({
  stores: [{ id: "a", name: "Glendale", tone: 0 }],
  rows: [row("2026-03-10", 40), row("2026-03-16", 100), row("2026-03-17", 60)],
  drawers: [{ storeId: "a", openedAt: new Date("2026-03-16T16:05:00Z"), closedAt: null, start: 200, sales: 100, refunds: 0, paidIn: 0, paidOut: 0, counted: 288 }],
  sent: new Set(), closed: new Set(), end: "2026-03-18", today: "2026-03-18",
})

it("opens on the week, then the pressed day, and falls back to the week where that day has no cash", () => {
  render(<CashPanel v={v} />)
  const card = () => within(screen.getByRole("region"))
  expect(card().getByText("$160.00", { selector: ".is-total b" })).toBeTruthy()

  fireEvent.click(screen.getByRole("button", { name: /Glendale, Mon Mar 16/ }))
  expect(card().getByText("$100.00", { selector: ".is-total b" })).toBeTruthy()

  expect(card().getByText("$12.00 short", { selector: "dd" })).toBeTruthy()
  expect(card().getByRole("link", { name: "Message the crew" }).getAttribute("href")).toBe("/dashboard/checks?check=a~now~EVENING&tab=messages")

  fireEvent.click(screen.getByRole("button", { name: "Week before" }))
  expect(card().getByText("$40.00", { selector: ".is-total b" })).toBeTruthy()
  expect(card().getByText("Week by week")).toBeTruthy()
})
