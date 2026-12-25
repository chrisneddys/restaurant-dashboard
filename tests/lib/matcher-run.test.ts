// The Matcher agent's automatic run: links only sure look-alikes, makes an
// item only for a product that looks like none of the owner's items, never
// for fees or numbers, honours a person's Undo, and reports statements.

import { describe, it, expect, vi, beforeEach } from "vitest"

vi.mock("@/lib/prisma", () => ({
  prisma: {
    ingredientMatchDecision: { findMany: vi.fn() },
    canonicalIngredient: { create: vi.fn() },
    ingredientSkuMatch: { findMany: vi.fn() },
    invoice: { findMany: vi.fn() },
  },
}))
vi.mock("@/lib/matcher-load", () => ({ loadMatcherInputs: vi.fn() }))
vi.mock("@/lib/ingredient-auto-match-persist", () => ({ persistResolvedGroups: vi.fn() }))
vi.mock("@/lib/withdraw-auto-link", () => ({ withdrawAutoLink: vi.fn() }))
vi.mock("@/lib/ingredient-embedding-sync", () => ({ syncCanonicalEmbedding: vi.fn() }))

import { prisma } from "@/lib/prisma"
import { loadMatcherInputs } from "@/lib/matcher-load"
import { persistResolvedGroups } from "@/lib/ingredient-auto-match-persist"
import { withdrawAutoLink } from "@/lib/withdraw-auto-link"
import { MAX_WITHDRAWN_PER_RUN, runMatcherAgent, readableProductName, NEW_MAX, SURE_SCORE } from "@/lib/matcher-run"
import type { Candidate, LineGroup, MatcherLine } from "@/lib/counter/matcher"
import type { ResolvedGroup } from "@/lib/ingredient-auto-match-core"

function line(id: string, name: string, sku: string | null = null): MatcherLine {
  return {
    id,
    canonicalIngredientId: null,
    sku,
    productName: name,
    quantity: 1,
    unit: "CS",
    packSize: 1,
    unitSize: null,
    unitSizeUom: null,
    unitPrice: 50,
    extendedPrice: 50,
    invoice: { invoiceDate: new Date("2026-12-10"), vendorName: "KEVIDKO", storeId: "s1" },
  }
}

function group(key: string, name: string, extra: Partial<LineGroup> = {}): LineGroup {
  return { key, vendor: "KEVIDKO", sku: null, name, spellings: [name], lines: [line(`l-${key}`, name)], spend: 50, ladderKeys: [`kevidko::name::${name.toLowerCase()}`], ...extra }
}

function candidate(g: LineGroup, over: Partial<Candidate>): Candidate {
  return {
    group: g,
    itemId: "item-1",
    score: 0.7,
    suggested: false,
    words: 0.7,
    sizeAgrees: false,
    safeLineIds: [],
    status: "link",
    price: null,
    diff: null,
    problem: null,
    readings: [],
    lineIds: [g.lines[0].id],
    storeless: 0,
    lastAt: null,
    ...over,
  }
}

function inputs(candidates: Candidate[], newProducts: LineGroup[]) {
  vi.mocked(loadMatcherInputs).mockResolvedValue({
    items: Array.from({ length: 25 }, (_, i) => ({ id: `item-${i + 1}`, name: i === 0 ? "gloves nitrile black" : `shelf item ${i}`, category: null, recipeUnit: null })),
    suggestedKeys: new Set<string>(),
    linked: [],
    unlinked: [...candidates.flatMap((c) => c.group.lines), ...newProducts.flatMap((g) => g.lines)],
    proposals: { candidates, newProducts, fees: [], prices: new Map() },
    day: new Date("2026-12-19"),
  } as never)
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(prisma.ingredientMatchDecision.findMany).mockResolvedValue([] as never)
  vi.mocked(prisma.invoice.findMany).mockResolvedValue([] as never)
  vi.mocked(prisma.canonicalIngredient.create).mockResolvedValue({ id: "new-1" } as never)
  vi.mocked(persistResolvedGroups).mockImplementation((async ({ resolved }: { resolved: ResolvedGroup[] }) => ({
    applied: resolved,
    costsUpdated: 0,
    failed: 0,
    suggested: 0,
  })) as never)
})

const persisted = () => (vi.mocked(persistResolvedGroups).mock.calls[0]?.[0].resolved ?? []) as ResolvedGroup[]

describe("runMatcherAgent looking back at its own links", () => {
  const at = new Date("2026-12-23T14:01:46.760Z")
  const decision = (id: string, productName: string, item: string) => ({
    id, sku: id, vendorName: "Sysco", productName, canonicalIngredientId: `${id}-item`, createdAt: at, canonicalIngredient: { name: item },
  })
  const taught = (id: string, confirmedAt: string) =>
    vi.mocked(prisma.ingredientSkuMatch.findMany).mockResolvedValue([
      { vendorKey: "sysco", sku: id, canonicalIngredientId: `${id}-item`, confirmedAt: new Date(confirmedAt) },
    ] as never)
  beforeEach(() => void vi.mocked(prisma.ingredientSkuMatch.findMany).mockResolvedValue([] as never))
  const live = (rows: unknown[]) =>
    vi.mocked(prisma.ingredientMatchDecision.findMany).mockImplementation((async (q: { where: { status: string } }) =>
      q.where.status === "APPLIED" ? rows : []) as never)

  it("takes back a cup it linked to a lid, and leaves a right link", async () => {
    inputs([], [])
    live([
      decision("cup", "Erthpls Cup Plastic RPET Clear 16 OZ", "erthpls lid plastic clear dome for burrito"),
      decision("gloves", "LARGE SOFT BLACK NITRILE GLOVES", "gloves nitrile black"),
    ])
    // The code it taught itself, written a moment before the decision.
    taught("cup", "2026-12-23T14:01:46.692Z")
    vi.mocked(withdrawAutoLink).mockResolvedValue(1)
    const r = await runMatcherAgent({ accountId: "acct", ownerId: "owner" })
    expect(vi.mocked(withdrawAutoLink).mock.calls).toEqual([["acct", "cup"]])
    expect(r.withdrawnProducts).toBe(1)
    expect(prisma.ingredientMatchDecision.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { accountId: "acct", status: "APPLIED", sku: { not: null }, layer: { in: ["auto-matcher", "auto-vector", "auto-llm"] } } }),
    )
  })

  it("leaves a link a person confirmed since, and a size the owner merged", async () => {
    inputs([], [])
    live([decision("cup", "CUP CLEAR", "lid clear"), decision("size", "GLOVE NITRILE SMALL", "glove nitrile large")])
    taught("cup", "2026-12-24T09:00:00Z")
    const r = await runMatcherAgent({ accountId: "acct", ownerId: "owner" })
    expect(withdrawAutoLink).not.toHaveBeenCalled()
    expect(r.withdrawnProducts).toBe(0)
  })

  it("changes nothing when too many look wrong at once", async () => {
    inputs([], [])
    live(Array.from({ length: MAX_WITHDRAWN_PER_RUN + 1 }, (_, i) => decision(`d${i}`, "CUP CLEAR", "lid clear")))
    const r = await runMatcherAgent({ accountId: "acct", ownerId: "owner" })
    expect(withdrawAutoLink).not.toHaveBeenCalled()
    expect(r.withdrawnProducts).toBe(0)
  })
})

describe("runMatcherAgent", () => {
  it("links a look-alike only with a second signal, never a held or question one", async () => {
    const sure = group("a", "LARGE BLACK NITRILE GLOVES")
    const weak = group("b", "BLACK GLOVES")
    const held = group("c", "NITRILE GLOVES BOX")
    const byWords = group("d", "NITRILE GLOVES BLACK LARGE")
    inputs(
      [
        candidate(sure, { suggested: true }),
        candidate(weak, { score: 0.65 }),
        candidate(held, { suggested: true, status: "held" }),
        candidate(byWords, { score: SURE_SCORE }),
      ],
      [],
    )
    const r = await runMatcherAgent({ accountId: "acct", ownerId: "owner" })
    expect(persisted().map((x) => x.group.productName)).toEqual(["LARGE BLACK NITRILE GLOVES", "NITRILE GLOVES BLACK LARGE"])
    expect(persisted().every((x) => x.layer === "auto-matcher" && x.canonicalIngredientId === "item-1")).toBe(true)
    expect(r.linkedProducts).toBe(2)
    expect(r.leftForYou).toBe(2)
  })

  it("links only the lines read right in a held group, and still leaves the rest for a person", async () => {
    const lines = [line("ok-1", "Syrup Sprite", "409"), line("misread", "Syrup Sprite", "409"), line("ok-2", "Syrup Sprite", "409")]
    const g = group("a", "Syrup Sprite", { sku: "409", lines })
    inputs([candidate(g, { suggested: true, status: "held", safeLineIds: ["ok-1", "ok-2"] })], [])
    const r = await runMatcherAgent({ accountId: "acct", ownerId: "owner" })
    expect(persisted().flatMap((x) => x.group.lineItemIds)).toEqual(["ok-1", "ok-2"])
    expect(r).toMatchObject({ linkedLines: 2, leftForYou: 1 })
    // The code is not learned: that would link the misread bill unchecked next time.
    expect(persisted().every((x) => x.learn === false)).toBe(true)
  })

  it("takes the same stated size as the second signal", async () => {
    inputs([candidate(group("a", "6X6X3 SUGARCANE CONTAINER"), { score: 0.7, sizeAgrees: true })], [])
    await runMatcherAgent({ accountId: "acct", ownerId: "owner" })
    expect(persisted()).toHaveLength(1)
  })

  it("makes one new item for a product like nothing on the shelf, never for fees, numbers or near misses", async () => {
    inputs(
      [],
      [
        group("n1", "MOP HEAD LOOP END SYNTHETIC BLUE", { bestScore: 0 }),
        group("n2", "903570", { bestScore: 0 }),
        group("n3", "FREIGHT CHARGE", { bestScore: 0 }),
        group("n4", "WHITE SUGARCANE FIBER HINGED CONTAINER", { bestScore: NEW_MAX }),
        group("n5", "Credit Memo", { bestScore: 0 }),
      ],
    )
    const r = await runMatcherAgent({ accountId: "acct", ownerId: "owner" })
    expect(prisma.canonicalIngredient.create).toHaveBeenCalledTimes(1)
    expect(vi.mocked(prisma.canonicalIngredient.create).mock.calls[0][0]).toMatchObject({
      data: { accountId: "acct", ownerId: "owner", name: "mop head loop end synthetic blue" },
    })
    expect(persisted()).toHaveLength(1)
    expect(persisted()[0]).toMatchObject({ layer: "auto-new", canonicalIngredientId: "new-1" })
    expect(r.createdItems).toBe(1)
  })

  it("makes no item when the ladder thinks it is an existing item, or when the shelf is nearly empty", async () => {
    const abbr = group("n1", "CHKN BRST BNLS SKNLS", { bestScore: 0 })
    inputs([], [abbr])
    const loaded = await vi.mocked(loadMatcherInputs).getMockImplementation()!("acct", new Date())
    vi.mocked(loadMatcherInputs).mockResolvedValue({ ...loaded, suggestedKeys: new Set(abbr.ladderKeys) } as never)
    await runMatcherAgent({ accountId: "acct", ownerId: "owner" })
    expect(prisma.canonicalIngredient.create).not.toHaveBeenCalled()

    vi.mocked(loadMatcherInputs).mockResolvedValue({ ...loaded, items: loaded.items.slice(0, 3) } as never)
    await runMatcherAgent({ accountId: "acct", ownerId: "owner" })
    expect(prisma.canonicalIngredient.create).not.toHaveBeenCalled()
  })

  it("makes one item, not two, for one new product spelled two ways", async () => {
    inputs(
      [],
      [
        group("n1", "MOP HEAD LOOP END SYNTHETIC BLUE", { bestScore: 0 }),
        group("n2", "BLUE SYNTHETIC MOP HEAD #32", { bestScore: 0 }),
      ],
    )
    await runMatcherAgent({ accountId: "acct", ownerId: "owner" })
    expect(prisma.canonicalIngredient.create).toHaveBeenCalledTimes(1)
  })

  it("honours a person's Undo: no relink to that item, no new item for that product", async () => {
    const g = group("a", "LARGE BLACK NITRILE GLOVES")
    const n = group("n", "MOP HEAD LOOP END SYNTHETIC BLUE", { bestScore: 0 })
    inputs([candidate(g, { suggested: true })], [n])
    vi.mocked(prisma.ingredientMatchDecision.findMany).mockResolvedValue([
      { groupKey: g.ladderKeys[0], vendorName: "V", sku: null, productName: "x", canonicalIngredientId: "item-1" },
      { groupKey: "another wording", vendorName: n.vendor, sku: n.sku, productName: n.name, canonicalIngredientId: "whatever" },
    ] as never)
    await runMatcherAgent({ accountId: "acct", ownerId: "owner" })
    expect(persistResolvedGroups).not.toHaveBeenCalled()
    expect(prisma.canonicalIngredient.create).not.toHaveBeenCalled()
  })

  it("reports an invoice whose every line is a number as a statement", async () => {
    inputs([], [])
    vi.mocked(loadMatcherInputs).mockResolvedValue({
      items: [],
      suggestedKeys: new Set<string>(),
      linked: [],
      unlinked: [line("x1", "903570"), line("x2", "903678")],
      proposals: { candidates: [], newProducts: [], fees: [], prices: new Map() },
      day: new Date("2026-12-19"),
    } as never)
    vi.mocked(prisma.invoice.findMany).mockResolvedValue([
      { id: "inv-s", vendorName: "Premier Deli", invoiceNumber: "903782", totalAmount: 6576, lineItems: [{ productName: "903570" }, { productName: "903678" }] },
      { id: "inv-ok", vendorName: "Sysco", invoiceNumber: "1", totalAmount: 10, lineItems: [{ productName: "Syrup Sprite" }, { productName: "903" }] },
    ] as never)
    const r = await runMatcherAgent({ accountId: "acct", ownerId: "owner" })
    expect(r.statements).toEqual([{ id: "inv-s", vendor: "Premier Deli", number: "903782", total: 6576 }])
    expect(vi.mocked(prisma.invoice.findMany).mock.calls[0][0]).toMatchObject({ where: { accountId: "acct" } })
  })

  it("never throws when its data cannot load", async () => {
    vi.mocked(loadMatcherInputs).mockRejectedValue(new Error("db down"))
    await expect(runMatcherAgent({ accountId: "acct", ownerId: "owner" })).resolves.toMatchObject({ linkedProducts: 0 })
  })
})

describe("readableProductName", () => {
  it.each([
    ["MOP HEAD #32 LOOP END SYNTHETIC BLUE", true],
    ["903570", false],
    ["Unnamed item", false],
    ["WRP DISCOUNT", false],
    ["Fuel Surcharge", false],
    ["CRV <25 OZ", false],
    ["ONIONS WHITE JUMBO", true],
  ])("%s -> %s", (name, ok) => {
    expect(readableProductName(name)).toBe(ok)
  })
})
