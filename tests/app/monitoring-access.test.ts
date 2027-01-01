// Every Monitoring page, desk and phone, is for the developer role.
import { readdirSync, readFileSync } from "node:fs"
import { expect, it } from "vitest"

const pages = ["src/app/dashboard/(counter)/admin/monitoring", "src/app/(mobile)/m/(counter)/monitoring"].flatMap((dir) =>
  readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith("page.tsx")).map((f) => `${dir}/${f}`),
)

it("finds both sets of pages", () => expect(pages.length).toBeGreaterThanOrEqual(22))
it.each(pages)("%s", (page) => {
  const src = readFileSync(page, "utf8")
  const check = src.search(/session\.user\.role !== "DEVELOPER"\) redirect\(/)
  expect(check).toBeGreaterThan(-1)
  // Before anything is read.
  const load = src.search(/= (await )?get\w*Section/)
  if (load > -1) expect(check).toBeLessThan(load)
})
