// @vitest-environment jsdom
import { render } from "@testing-library/react"
import { expect, it } from "vitest"
import { LaborFigures } from "@/app/dashboard/(counter)/labor/labor-figures-ui"

it("names the schedule gap from its own sentence, not from a headline about something else", () => {
  const h = {
    verdict: {
      tone: "warn",
      headline: "Time records need fixing: 2 missed clock-outs",
      body: [{ text: "Labor was 27%. That is " }, { text: "12.5 h over", strong: true }, { text: " the 121.5 h published" }, { text: ", about $240 of labor." }],
    },
    cells: [],
  } as unknown as Parameters<typeof LaborFigures>[0]["h"]
  const text = render(<LaborFigures h={h} />).container.textContent
  expect(text).toContain("Over the published schedule")
  expect(text).toContain("about $240")
  expect(text).not.toContain("missed clock-outs")
})
