import { describe, expect, it } from "vitest"
import { linksFor, rowHref } from "@/lib/chat/links-for"
import { linker, linksNamedIn, recordsToOpen } from "@/lib/chat/link-words"

const stores = [
  { id: "gl", name: "Chris N Eddy's - Glendale" },
  { id: "hw", name: "Chris N Eddy's - Hollywood" },
]
const today = "2026-12-22"
const run = (toolName: string, args: unknown, result: unknown) => linksFor({ toolName, args, result, stores, today })

const invoices = {
  invoices: [
    { invoiceId: "i1", invoiceNumber: "903819", vendor: "Premier Meats", storeId: "gl", store: "Glendale", date: "2026-12-22", totalAmount: 583.5 },
    { invoiceId: "i2", invoiceNumber: "396436-00", vendor: "Vitco Foods", storeId: "gl", store: "Glendale", date: "2026-12-22", totalAmount: 952.71 },
  ],
}

describe("linksFor", () => {
  it("gives an invoice, its vendor and its store's day their own pages", () => {
    const links = run("listInvoices", { storeIds: ["gl"] }, invoices)
    const at = (href: string) => links.find((l) => l.href === href)
    expect(at("/dashboard/invoices/i1")).toMatchObject({ kind: "invoice", label: "Premier Meats #903819" })
    expect(at("/dashboard/operations/vendors/Vitco%20Foods")?.words).toContain("Vitco")
    expect(at("/dashboard/stores/gl/day?date=2026-12-22")?.label).toBe("Tue, Dec 22 at Glendale")
    expect(at("/dashboard/invoices/all?store=gl")?.kind).toBe("page")
  })

  it("links an hour of one day to that hour's orders, and nothing for a longer span", () => {
    const rows = [{ hour: 19, count: 12, netSales: 300 }]
    expect(run("getHourlyTrend", { storeIds: ["gl"], dateRange: { from: "2026-12-20", to: "2026-12-20" } }, rows)[0].href).toContain("store=gl&hour=19")
    expect(run("getHourlyTrend", { storeIds: ["gl"], dateRange: { from: "2026-12-01", to: "2026-12-20" } }, rows).some((l) => l.kind === "hour")).toBe(false)
  })

  it("gives a day still to come no page", () => {
    expect(run("getRevenueForecast", { storeIds: ["gl"] }, [{ date: "2026-12-30", p50: 1 }]).some((l) => l.kind === "day")).toBe(false)
  })

  it("links a person, their check and what they were found by", () => {
    const links = run("getPerson", { name: "maria" }, {
      personId: "c1", name: "Maria G.", checks: [{ storeId: "gl", date: "2026-12-20", check: "Night" }],
    })
    expect(links.map((l) => l.href)).toEqual(
      expect.arrayContaining(["/dashboard/labor/people/c1", "/dashboard/checks/history?store=gl&day=2026-12-20&kind=EVENING"]),
    )
    expect(run("findRecord", {}, { records: [{ recordKind: "order", id: "o9", title: "Order #A1B2C" }] })[0]).toMatchObject({
      kind: "order", href: "/dashboard/orders/o9", words: ["Order #A1B2C", "#A1B2C"],
    })
  })

  it("opens a found person whose id the model never sees", () => {
    expect(run("findRecord", {}, { records: [{ recordKind: "person", personId: "c1", title: "Maria G." }] })[0]).toMatchObject({
      kind: "person", href: "/dashboard/labor/people/c1",
    })
  })

  it("opens a found dish on dates it sold in, and a found recipe", () => {
    const [dish, recipe] = run("findRecord", {}, { records: [{ recordKind: "dish", id: "Single Slider", title: "Single Slider" }, { recordKind: "recipe", id: "r1", title: "House Sauce" }] })
    expect(dish.href).toMatch(/^\/dashboard\/menu\/catalog\/single-slider\?range=custom&from=\d{4}-\d\d-\d\d&to=\d{4}-\d\d-\d\d$/)
    expect(recipe).toMatchObject({ kind: "recipe", href: "/dashboard/recipes/r1" })
  })

  it("reads a store's name off a queryData row", () => {
    expect(rowHref({ store: "Chris N Eddy's - Glendale", day: "2026-12-20" }, today, stores)).toBe("/dashboard/stores/gl/day?date=2026-12-20")
  })
})

describe("an answer's words", () => {
  const links = run("listInvoices", { storeIds: ["gl"] }, invoices)

  it("links each record once, by number, amount, vendor or day", () => {
    const parts = linker(links)("Premier #903819 came Dec 22 for $583.50. Vitco was $952.71.")
    expect(parts.filter((p) => typeof p !== "string").map((p) => (p as { text: string }).text)).toEqual(["Premier", "#903819", "Dec 22", "Vitco", "$952.71"])
    expect(parts.map((p) => (typeof p === "string" ? p : p.text)).join("")).toBe("Premier #903819 came Dec 22 for $583.50. Vitco was $952.71.")
  })

  it("never reads a span as a day, or a number inside another", () => {
    expect(linksNamedIn("Dec 22 – 28 and 1903819 and $952.719", links)).toEqual([])
  })

  it("drops a word two records share", () => {
    const two = run("x", {}, [{ storeId: "gl", date: "2026-12-20" }, { storeId: "hw", date: "2026-12-20" }])
    expect(linksNamedIn("Dec 20 was slow", two)).toEqual([])
  })

  it("opens what the answer names, and leaves out rows already on screen", () => {
    expect(recordsToOpen("The newest is $583.50", links, new Set()).map((l) => l.href)).toEqual(["/dashboard/invoices/i1"])
    expect(recordsToOpen("The newest is $583.50", links, new Set(["/dashboard/invoices/i1"]))).toEqual([])
  })
})
