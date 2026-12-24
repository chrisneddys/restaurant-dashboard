import { describe, expect, it } from "vitest"
import { isCurrentPage, railPages } from "@/components/counter/shell/rail-pages"
import { NAV_GROUPS, isActive } from "@/lib/counter/nav"

const links = (...a: Parameters<typeof railPages>) => railPages(...a).map((p) => [p.label, p.to])

describe("railPages", () => {
  it("lists Labor's write-ups, and one store once a store is picked", () => {
    expect(links("labor", "/dashboard/labor", "range=d7").map(([label]) => label)).toEqual(["Hours and cost", "Write-ups"])
    expect(links("labor", "/dashboard/labor", "range=d7&store=s1").map(([label]) => label)).toEqual(["All stores", "Write-ups", "One store"])
  })

  it("has no list for a section with one page", () => {
    expect(links("pnl", "/dashboard/pnl", "range=d7")).toEqual([])
  })

  it("keeps COGS' other page, and marks One store when it is open", () => {
    const pages = railPages("cogs", "/dashboard/cogs/s1", "")
    expect(pages.map((p) => p.label)).toEqual(["Food cost", "Planned vs used", "One store"])
    expect(pages.filter((p) => isCurrentPage(p, pages, "/dashboard/cogs/s1")).map((p) => p.label)).toEqual(["One store"])
  })

  it("lists every page it names under a section the rail opens for it", () => {
    // Menu > Profit and Vendors > Packaging live outside their section's own path.
    for (const item of NAV_GROUPS.flatMap((g) => g.items)) {
      for (const page of railPages(item.id, item.href, "")) {
        expect(isActive(item, page.href), `${item.label} > ${page.label}`).toBe(true)
      }
    }
  })
})
