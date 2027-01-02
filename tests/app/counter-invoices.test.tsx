// @vitest-environment jsdom
/**
 * The Invoices tabs and the invoice page, rendered from what their adapters
 * actually return (Prisma mocked), so a field the client reads and the
 * adapter does not write fails here rather than on the owner's screen.
 */
import { describe, it, expect, vi, beforeEach } from "vitest"
import { fireEvent, render, screen, within } from "@testing-library/react"

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: () => {}, refresh: () => {} }),
  usePathname: () => "/dashboard/invoices",
  useSearchParams: () => new URLSearchParams(""),
}))
vi.mock("@/lib/prisma", () => ({
  prisma: { canonicalIngredient: { findMany: vi.fn(async (): Promise<unknown[]> => []) }, checkClosure: { findMany: vi.fn(async () => []) }, notBuying: { findMany: vi.fn(async (): Promise<unknown[]> => []) }, countItem: { findMany: vi.fn(async () => []) }, invoice: { findMany: vi.fn(), findFirst: vi.fn() } },
}))
vi.mock("@/lib/account-stores", () => ({ getScopedStores: vi.fn() }))
vi.mock("@/lib/counter/adapters/bought-vs-sold", () => ({
  loadSoldRows: vi.fn(async () => { throw new Error("no orders here") }),
  loadUseInputs: vi.fn(async () => { throw new Error("no recipes here") }),
}))
vi.mock("@/lib/counter/actions/invoice", () => ({
  markInvoiceReturn: vi.fn(),
  resolveInvoiceReview: vi.fn(),
  confirmInvoiceStore: vi.fn(),
  answerNoCharge: vi.fn(),
  handlePastDue: vi.fn(),
}))

import { prisma } from "@/lib/prisma"
import { getScopedStores } from "@/lib/account-stores"
import { loadSoldRows, loadUseInputs } from "@/lib/counter/adapters/bought-vs-sold"
import { answerNoCharge, confirmInvoiceStore, handlePastDue } from "@/lib/counter/actions/invoice"
import { getInvoicesSectionPromises } from "@/lib/counter/adapters/invoices"
import { getInvoiceSectionPromises } from "@/lib/counter/adapters/invoice"
import { ready } from "@/lib/counter/section-data"
import { buildUseBook } from "@/lib/counter/bought-vs-sold"
import { CounterInvoicesClient } from "@/app/dashboard/(counter)/invoices/counter-invoices-client"
import { AllInvoicesClient } from "@/app/dashboard/(counter)/invoices/all/all-invoices-client"
import { CounterInvoiceClient } from "@/app/dashboard/(counter)/invoices/[id]/counter-invoice-client"

const asMock = (fn: unknown) => fn as ReturnType<typeof vi.fn>
const TODAY = new Date("2026-10-20T20:00:00.000Z")

const listLine = (n: number) => ({
  productName: "Beef",
  canonicalIngredientId: "ing_1",
  canonicalIngredient: { name: "ground beef" },
  quantity: 1,
  unit: "CS",
  unitPrice: n,
  extendedPrice: n,
})

const inv = (id: string, status: string, lines: number[], subtotal: number) => ({
  id,
  storeId: "store_a",
  isReturn: false,
  invoiceNumber: `N-${id}`,
  vendorName: "Sysco",
  invoiceDate: new Date("2026-10-15T00:00:00.000Z"),
  createdAt: new Date("2026-10-15T00:00:00.000Z"),
  dueDate: null,
  totalAmount: subtotal,
  subtotal,
  status,
  pdfBlobPathname: "invoices/a_-b.pdf",
  reviewReasons: null,
  lineItems: lines.map(listLine),
})

async function resolved<T extends Record<string, Promise<unknown>>>(s: T) {
  const out = {} as { [K in keyof T]: Awaited<T[K]> }
  for (const k of Object.keys(s) as Array<keyof T>) out[k] = (await s[k]) as Awaited<T[typeof k]>
  return out
}

async function invoicesSections() {
  asMock(prisma.invoice.findMany).mockResolvedValue([
    inv("short", "MATCHED", [100], 312.4),
    inv("held", "REVIEW", [500], 500),
    inv("fine", "APPROVED", [200], 200),
    inv("rej", "REJECTED", [90], 90),
  ])
  asMock(getScopedStores).mockResolvedValue([{ id: "store_a", name: "Van Nuys" }])
  return resolved(
    getInvoicesSectionPromises({
      range: { start: new Date("2026-10-14T00:00:00.000Z"), end: new Date("2026-10-20T00:00:00.000Z") },
      presetId: "d7",
      storeId: null,
      accountId: "acct_ours",
      today: TODAY,
    }),
  )
}

const movers = ready({
  rows: [
    {
      key: "ing_1",
      href: "/dashboard/ingredients/ing_1",
      name: "Ground beef",
      invoiceName: "ground beef",
      was: "$3.84",
      now: "$4.18",
      change: "$3.84 to $4.18 a lb",
      up: true,
      pct: "▲ 9%",
      bought: "910 lb",
      monthly: "Costs you $264 more a month",
      amount: "$264",
      amountNote: "more a month",
      dollars: 264,
      recipes: "in 5 recipes",
      packVaries: false,
    },
  ],
  note: "Biggest money first.",
})

describe("Invoices · This week", () => {
  beforeEach(() => vi.clearAllMocks())

  it("opens on one sentence, keeps Needs you folded, and lists the week by day", async () => {
    const s = await invoicesSections()
    const { container } = render(<CounterInvoicesClient sub="All stores" sections={{ week: s.week }} prices={{ movers }} />)
    // 3 of 4 are live (one rejected); "short" and "held" need the owner.
    expect(screen.getByText("3 invoices came in this week for $1,012.40.")).toBeTruthy()
    expect(screen.getByText(/1 is checked and counted in food cost/)).toBeTruthy()
    expect(screen.getByText("2 invoices need you")).toBeTruthy()
    const fold = container.querySelector("#iv-needs details") as HTMLDetailsElement
    expect(fold).toBeTruthy()
    expect(fold.open).toBe(false)
    expect(within(fold).getByText("2 invoices · $812.40")).toBeTruthy()
    const fix = within(fold).getByRole("link", { name: "Open and fix" })
    expect(fix.getAttribute("href")).toBe("/dashboard/invoices/short")
    expect(within(fold).getByRole("link", { name: "Check it" }).getAttribute("href")).toBe("/dashboard/invoices/held")
    // The pill opens the fold.
    fireEvent.click(screen.getByRole("button", { name: "2 need you · $812.40" }))
    expect(fold.open).toBe(true)
    expect(screen.getByText("Doesn't add up")).toBeTruthy()
    expect(screen.getByText("Set aside")).toBeTruthy()
    expect(screen.getByText("$3.84 to $4.18 a lb")).toBeTruthy()
    expect(screen.getByText("Costs you $264 more a month")).toBeTruthy()
    expect(screen.getByRole("link", { hidden: true, name: "Every price that changed" }).getAttribute("href")).toBe("/dashboard/invoices/prices")
    // Three tabs under Needs you, opening on what came in (#556).
    expect(within(screen.getByRole("group", { name: "Invoices views" })).getAllByRole("button").map((t) => [t.textContent, t.getAttribute("aria-pressed")])).toEqual([
      ["What came in", "true"], ["Prices that changed", "false"], ["Who you paid", "false"],
    ])
  })

  it("asks which store a bill with no store is for, with none picked for them (#450)", async () => {
    const loose = {
      ...inv("loose", "REVIEW", [1779], 1779),
      storeId: null,
      store: null,
      reviewReasons: [{ kind: "no_store_match", message: "No store matched the delivery address on this bill." }],
    }
    asMock(prisma.invoice.findMany).mockResolvedValue([loose])
    asMock(getScopedStores).mockResolvedValue([
      { id: "store_a", name: "Chris N Eddys - Van Nuys" },
      { id: "store_g", name: "Chris N Eddys - Glendale" },
    ])
    asMock(confirmInvoiceStore).mockResolvedValue({ ok: true, settled: false })
    const s = await resolved(
      getInvoicesSectionPromises({
        range: { start: new Date("2026-10-14T00:00:00.000Z"), end: new Date("2026-10-20T00:00:00.000Z") },
        presetId: "d7",
        storeId: null,
        accountId: "acct_ours",
        today: TODAY,
      }),
    )
    render(<CounterInvoicesClient sub="All stores" sections={{ week: s.week }} prices={{ movers }} />)
    const pick = screen.getByLabelText("Which store is it for?") as HTMLSelectElement
    const save = screen.getByRole("button", { name: "Save to this store" }) as HTMLButtonElement
    expect(pick.value).toBe("")
    expect(save.disabled).toBe(true)
    fireEvent.change(pick, { target: { value: "store_g" } })
    fireEvent.click(save)
    expect(confirmInvoiceStore).toHaveBeenCalledWith("loose", "store_g")
    expect(await screen.findByText(/saved to Glendale. It still needs a look/)).toBeTruthy()
  })

  it("says which bill looks missing under Needs you, and links to the vendor (#554)", async () => {
    const days = ["10-07", "10-03", "09-29", "09-25", "09-21", "09-17"]
    const beef = days.map((d, i) => ({ ...inv(`b${i}`, "MATCHED", [100], 100), invoiceDate: new Date(`2026-${d}T00:00:00.000Z`), createdAt: new Date(`2026-${d}T20:00:00.000Z`) }))
    const refused = { ...inv("copy", "REJECTED", [100], 100) }
    asMock(prisma.invoice.findMany).mockResolvedValue([refused, ...beef])
    asMock(prisma.canonicalIngredient.findMany).mockResolvedValue([{ id: "ing_1", category: "Meat", _count: { recipeIngredients: 1 } }])
    asMock(getScopedStores).mockResolvedValue([{ id: "store_a", name: "Chris N Eddys - Van Nuys", lifecycleStage: "ready" }])
    const load = () => resolved(getInvoicesSectionPromises({
      range: { start: new Date("2026-10-14T00:00:00.000Z"), end: new Date("2026-10-20T00:00:00.000Z") },
      presetId: "d7", storeId: null, accountId: "acct_ours", today: TODAY,
    }))
    render(<CounterInvoicesClient sub="All stores" sections={{ week: (await load()).week }} prices={{ movers }} />)
    expect(screen.getByText("Van Nuys: a bill from Sysco looks missing")).toBeTruthy()
    expect(screen.getByText(/No ground beef bill for 13 days. It usually comes every 4 days./)).toBeTruthy()
    expect(screen.getByRole("link", { name: "Open Sysco" }).getAttribute("href")).toContain("/dashboard/operations/vendors/Sysco")
    expect(asMock(prisma.canonicalIngredient.findMany).mock.calls[0][0].where).toEqual({ accountId: "acct_ours" })
    expect(asMock(prisma.checkClosure.findMany).mock.calls[0][0].where.store).toEqual({ accountId: "acct_ours" })

    // Not buying it for now, on Items & sizes: nothing to chase either (#582).
    asMock(prisma.notBuying.findMany).mockResolvedValueOnce([{ storeId: "store_a", canonicalIngredientId: "ing_1", canonicalIngredient: { name: "Ground Beef" } }])
    const quiet = await load()
    expect(JSON.stringify(quiet.week)).not.toContain("looks missing")
    expect(asMock(prisma.notBuying.findMany).mock.calls[0][0].where).toEqual({ store: { accountId: "acct_ours" } })

    // The store stopped selling it six days ago: not a bill to chase (#582).
    const book = buildUseBook(
      new Map([["r1", { name: "Burger", servingSize: 1, yieldUnit: null, lines: [{ quantity: 1, unit: "lb", canonicalIngredientId: "ing_1", componentRecipeId: null }] }]]),
      [{ ingredientId: "ing_1", unit: "lb" }] as never,
    )
    asMock(loadUseInputs).mockResolvedValue({ items: [], packs: new Map(), book, itemRecipe: (_s: string, n: string) => (n === "Burger" ? "r1" : undefined), addOnRecipe: () => undefined })
    const sells = (until: number) => ({
      bounds: [], addOns: [],
      items: Array.from({ length: 45 }, (_, seg) => [
        { storeId: "store_a", seg, canceled: false, name: "Fries", qty: 300 },
        ...(seg < until ? [{ storeId: "store_a", seg, canceled: false, name: "Burger", qty: 90 }] : []),
      ]).flat(),
    })
    asMock(loadSoldRows).mockResolvedValue(sells(39))
    const paused = (await load()).week
    if (paused.status !== "ready") throw new Error(paused.status)
    expect(paused.data.missing).toEqual([])
    expect(asMock(loadSoldRows).mock.calls.at(-1)![0]).toMatchObject({ accountId: "acct_ours", storeIds: ["store_a"] })
    asMock(loadSoldRows).mockResolvedValue(sells(45))
    const selling = (await load()).week
    if (selling.status !== "ready") throw new Error(selling.status)
    expect(selling.data.missing).toHaveLength(1)

    // A newer bill from them with no store yet may be the very one.
    asMock(prisma.invoice.findMany).mockResolvedValue([{ ...inv("held", "REVIEW", [100], 100), storeId: null }, ...beef])
    const held = (await load()).week
    if (held.status !== "ready") throw new Error(held.status)
    expect(held.data.missing).toEqual([])

    // The page stands without the reminder when what the stores usually buy cannot be read.
    asMock(prisma.canonicalIngredient.findMany).mockRejectedValue(new Error("down"))
    const week = (await load()).week
    if (week.status !== "ready") throw new Error(week.status)
    expect(week.data.missing).toEqual([])
    asMock(prisma.canonicalIngredient.findMany).mockResolvedValue([])
  })

  it("asks whether goods at no charge came, until someone says (#572)", async () => {
    const mix = (id: string, over: Record<string, unknown>) => ({ ...listLine(50), id, lineNumber: 1, sku: "7087727", productName: "ICE CREAM MIX", canonicalIngredient: { name: "ice cream mix" }, quantity: 6, ...over })
    const paid = { ...inv("paid", "MATCHED", [], 300), invoiceDate: new Date("2026-08-01T00:00:00.000Z"), lineItems: [mix("l0", { extendedPrice: 300 })] }
    const free = { ...inv("free", "MATCHED", [], 0), lineItems: [
      mix("l1", { unitPrice: 0, extendedPrice: 0 }),
      // Never charged for by this vendor, and a price read into the quantity: neither is asked about.
      mix("l2", { sku: "999", unitPrice: 0, extendedPrice: 0 }),
      mix("l3", { quantity: 3.19, unitPrice: 3.19, extendedPrice: 0 }),
    ] }
    asMock(getScopedStores).mockResolvedValue([{ id: "store_a", name: "Chris N Eddys - Van Nuys" }])
    const load = async (bill: unknown) => {
      asMock(prisma.invoice.findMany).mockResolvedValue([bill, paid])
      return (await resolved(getInvoicesSectionPromises({
        range: { start: new Date("2026-10-14T00:00:00.000Z"), end: new Date("2026-10-20T00:00:00.000Z") },
        presetId: "d7", storeId: null, accountId: "acct_ours", today: TODAY,
      }))).week
    }
    asMock(answerNoCharge).mockResolvedValue({ ok: true })
    render(<CounterInvoicesClient sub="All stores" sections={{ week: await load(free) }} prices={{ movers }} />)
    expect(screen.getByText("6 cases of soft serve mix at no charge. Did they arrive?")).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "No, not delivered" }))
    expect(answerNoCharge).toHaveBeenCalledWith("free", "l1", false)
    fireEvent.click(await screen.findByRole("button", { name: "Undo" }))
    expect(answerNoCharge).toHaveBeenLastCalledWith("free", "l1", null)

    const answered = await load({ ...free, reviewReasons: [{ kind: "no_charge", message: "", lineId: "l1", arrived: true, quantity: 6 }] })
    if (answered.status !== "ready") throw new Error(answered.status)
    expect(answered.data.free).toEqual([])
    // An answer is not something to check.
    expect(answered.data.needs).toEqual([])
  })

  it("says a vendor emailed that a bill is past due, until it is handled (#586)", async () => {
    const mail = (over: object = {}) => ({ vendorName: "KEVIDKO", invoiceNumber: "381969", emailSubject: "Past Due - Invoice from KEVIDKO: 381969", emailReceivedAt: new Date("2026-10-18T17:00:00.000Z"), ...over })
    const bill = (reviewReasons: unknown = null, over: object = {}) => ({ ...inv("kev", "MATCHED", [100], 100), vendorName: "KEVIDKO", invoiceNumber: "381969", dueDate: new Date("2026-10-10T00:00:00.000Z"), reviewReasons, ...over })
    asMock(getScopedStores).mockResolvedValue([{ id: "store_a", name: "Chris N Eddys - Van Nuys" }])
    const load = async (mails: unknown[], ...bills: unknown[]) => {
      asMock(prisma.invoice.findMany).mockImplementation(async (q: { where: { emailSubject?: unknown } }) => (q.where.emailSubject ? mails : bills))
      const s = await resolved(getInvoicesSectionPromises({
        range: { start: new Date("2026-10-14T00:00:00.000Z"), end: new Date("2026-10-20T00:00:00.000Z") },
        presetId: "d7", storeId: null, accountId: "acct_ours", today: TODAY,
      }))
      if (s.week.status !== "ready" || s.list.status !== "ready") throw new Error(s.week.status)
      return { week: s.week, due: s.week.data.pastDue, list: s.list.data.rows }
    }
    const older = mail({ emailReceivedAt: new Date("2026-10-11T17:00:00.000Z") })
    const first = await load([older, mail()], bill())
    expect(first.list[0].pastDue).toBe("past due notice Oct 18")
    // It is no reason to check the bill, and no figure moves.
    expect(first.week.data.needs).toEqual([])
    const mailQuery = asMock(prisma.invoice.findMany).mock.calls.map((c) => c[0]).find((q) => q.where.emailSubject)
    expect(mailQuery.where.accountId).toBe("acct_ours")

    asMock(handlePastDue).mockResolvedValue({ ok: true })
    render(<CounterInvoicesClient sub="All stores" sections={{ week: first.week }} prices={{ movers }} />)
    expect(screen.getByText("KEVIDKO says bill #381969 is past due")).toBeTruthy()
    expect(screen.getByText(/Van Nuys, \$100.00, due Oct 10. They have sent 2 notices, the newest on Oct 18./)).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "It's handled" }))
    expect(handlePastDue).toHaveBeenCalledWith("kev", "2026-10-18T17:00:00.000Z")
    fireEvent.click(await screen.findByRole("button", { name: "Undo" }))
    expect(handlePastDue).toHaveBeenLastCalledWith("kev", null)

    const handled = [{ kind: "past_due_handled", message: "", noticeAt: "2026-10-18T17:00:00.000Z" }]
    const quiet = await load([older, mail()], bill(handled))
    expect([quiet.due, quiet.week.data.needs, quiet.list[0].pastDue]).toEqual([[], [], null])
    // A later notice asks again.
    expect((await load([mail(), mail({ emailReceivedAt: new Date("2026-10-19T17:00:00.000Z") })], bill(handled))).due).toHaveLength(1)
    // Another vendor's bill with that number, a copy set aside, a credit, and a subject that only mentions it.
    expect((await load([mail()], bill(null, { vendorName: "Sysco" }), bill(null, { status: "REJECTED" }), bill(null, { isReturn: true }))).due).toEqual([])
    expect((await load([mail({ emailSubject: "Your past due balance is cleared" })], bill())).due).toEqual([])
    // Junk mail and an unknown sender do not speak for the vendor; a number too thin to name one bill matches nothing.
    expect((await load([mail({ status: "REJECTED", reviewReasons: [{ kind: "junk_mail" }] }), mail({ status: "REVIEW", reviewReasons: [{ kind: "new_sender" }] })], bill())).due).toEqual([])
    expect((await load([mail({ invoiceNumber: "N/A" })], bill(null, { invoiceNumber: "N/A" }))).due).toEqual([])
    // The same vendor spelled another way is the same vendor.
    expect((await load([mail({ vendorName: "Kevidko." })], bill())).due).toHaveLength(1)
    // Over a month old: off the list of things to do, still on the bill.
    const stale = await load([mail({ emailReceivedAt: new Date("2026-08-30T17:00:00.000Z") })], bill())
    expect([stale.due, stale.list[0].pastDue]).toEqual([[], "past due notice Aug 30"])
    asMock(prisma.invoice.findMany).mockReset()
  })

  it("answers a store-only hold in one tap, and counts lines with no ingredient", async () => {
    const held = {
      ...inv("glen", "REVIEW", [1779], 1779),
      storeId: "store_g",
      reviewReasons: [{ kind: "low_match_confidence", message: "Store auto-match confidence is 75%." }],
    }
    const supplies = inv("ifs", "MATCHED", [100], 140)
    supplies.lineItems.push({ ...listLine(40), productName: "CONT BAGASSE PF", canonicalIngredientId: null, canonicalIngredient: null } as never)
    asMock(prisma.invoice.findMany).mockResolvedValue([held, supplies])
    asMock(getScopedStores).mockResolvedValue([
      { id: "store_a", name: "Chris N Eddys - Van Nuys" },
      { id: "store_g", name: "Chris N Eddys - Glendale" },
    ])
    asMock(confirmInvoiceStore).mockResolvedValue({ ok: true, settled: true })
    const s = await resolved(
      getInvoicesSectionPromises({
        range: { start: new Date("2026-10-14T00:00:00.000Z"), end: new Date("2026-10-20T00:00:00.000Z") },
        presetId: "d7",
        storeId: null,
        accountId: "acct_ours",
        today: TODAY,
      }),
    )
    render(<CounterInvoicesClient sub="All stores" sections={{ week: s.week }} prices={{ movers }} />)
    expect(screen.getByText("$40.00 of supplies")).toBeTruthy()
    expect(screen.getByText(/Is this Glendale\?/)).toBeTruthy()
    expect(screen.getByRole("link", { name: "Link them" }).getAttribute("href")).toBe("/dashboard/ingredients")
    fireEvent.click(screen.getByRole("button", { name: "Different store" }))
    expect((screen.getByLabelText("Move it to") as HTMLSelectElement).value).toBe("store_a")
    fireEvent.click(screen.getByRole("button", { name: "Yes, Glendale" }))
    expect(confirmInvoiceStore).toHaveBeenCalledWith("glen", "store_g")
    expect((await screen.findAllByText(/saved to Glendale and approved/i)).length).toBeGreaterThan(0)
  })
})

describe("Invoices · All invoices", () => {
  beforeEach(() => vi.clearAllMocks())

  it("opens on the view a tile asked for, and switches views from the chips", async () => {
    const s = await invoicesSections()
    render(
      <AllInvoicesClient
        params=""
        stores={[{ id: "store_a", name: "Van Nuys", stage: "trading" }]}
        today={TODAY}
        initialView="gaps"
        sections={{ list: s.list, spend: s.spend, products: s.products, documents: s.documents }}
      />,
    )
    expect(screen.getByText(/^1 invoice · /)).toBeTruthy()
    expect(screen.getByText(/#N-short/)).toBeTruthy()
    expect(screen.queryByText(/#N-fine/)).toBeNull()

    fireEvent.click(screen.getByRole("button", { name: /^All/ }))
    expect(screen.getByText(/^4 invoices · /)).toBeTruthy()
    expect(screen.getByText(/#N-rej/)).toBeTruthy()

    // Every status without a chip of its own is in the menu beside them.
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "rejected" } })
    expect(screen.getByText(/^1 invoice · /)).toBeTruthy()
    expect(within(screen.getByText(/#N-rej/).closest("li")!).getByText("Set aside")).toBeTruthy()
  })
})

describe("Invoices · one invoice", () => {
  beforeEach(() => vi.clearAllMocks())

  it("locks approve while the lines do not tie out, and says why", async () => {
    asMock(prisma.invoice.findFirst).mockResolvedValue({
      id: "inv_1",
      invoiceNumber: "448812",
      vendorName: "Sysco",
      invoiceDate: new Date("2026-10-21T00:00:00Z"),
      dueDate: null,
      status: "REVIEW",
      totalAmount: 312.4,
      subtotal: 312.4,
      taxAmount: 0,
      isReturn: false,
      reviewReasons: null,
      matchConfidence: 0.98,
      emailSubject: "Invoice 448812",
      emailReceivedAt: new Date("2026-10-23T10:00:00Z"),
      attachmentName: "448812.pdf",
      pdfBlobPathname: "invoices/abc_-def.pdf",
      pdfSize: 300_000,
      extractionModel: "gemini",
      rawExtractionJson: null,
      store: { name: "Van Nuys" },
      lineItems: [
        {
          lineNumber: 1,
          sku: null,
          productName: "Beef",
          quantity: 1,
          unit: "CS",
          unitPrice: 100,
          extendedPrice: 100,
          packSize: null,
          unitSize: null,
          unitSizeUom: null,
          matchSource: "sku",
          canonicalIngredient: { name: "ground beef" },
        },
      ],
    })
    const s = await resolved(getInvoiceSectionPromises({ invoiceId: "inv_1", accountId: "acct_ours" }))
    render(<CounterInvoiceClient stores={[]} title="448812" vendor="Sysco" sections={s} />)
    const approve = screen.getByRole("button", { name: "Approve" }) as HTMLButtonElement
    expect(approve.disabled).toBe(true)
    expect(screen.getByText(/approve this once the difference is under a dollar/)).toBeTruthy()
    expect(screen.getByText("The lines are $212.40 short")).toBeTruthy()
    expect(screen.getByText("Doesn't add up")).toBeTruthy()
  })
})
