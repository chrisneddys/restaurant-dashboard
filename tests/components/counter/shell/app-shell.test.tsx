// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from "vitest"
import { fireEvent, render, screen, within } from "@testing-library/react"

/*
 * `AppShell` reads the URL itself now — it is mounted by
 * `src/app/dashboard/(counter)/layout.tsx`, not by a page, and the store
 * switcher and the ask surface read `usePathname()` / `useSearchParams()`
 * instead of taking `pathname`, `params`, `selectedStoreId`, `onSelectStore`,
 * `presetId` and `onSelectPreset` as props. Outside a real App Router tree
 * those hooks throw, so this stands one in for them; `PATHNAME` is what the
 * per-test `shell()` below drives.
 */
let PATHNAME = "/dashboard"
const push = vi.fn()
vi.mock("next/navigation", () => ({
  usePathname: () => PATHNAME,
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push }),
}))

import { AppShell, EntryItem } from "@/components/counter/shell/app-shell"
import { PageHead } from "@/components/counter/shell/page-head"
import { usePageChrome } from "@/components/counter/shell/page-chrome"
import { useLeaveGuard } from "@/components/counter/keep/use-leave-guard"

function setReducedMotion(matches: boolean) {
  vi.stubGlobal("matchMedia", () => ({
    matches, media: "(prefers-reduced-motion: reduce)",
    addEventListener: () => {}, removeEventListener: () => {},
  }))
}

const stores = [
  { id: "hollywood", name: "Hollywood", stage: "trading" as const },
  { id: "glendale", name: "Glendale", stage: "pre_open" as const },
]

/**
 * The shell as a LAYOUT renders it, with a page's own `PageHead` as the first
 * of its children — which is exactly where the shell used to render it, and
 * why the DOM under `#ct-main` did not move when the chrome went up a level.
 */
function shell(
  props: Partial<Parameters<typeof AppShell>[0]> & { sub?: string; actions?: React.ReactNode } = {},
) {
  const { sub, actions, ...shellProps } = props
  return render(
    <AppShell {...shellProps}>
      <PageHead title="7 days to Aug 21" sub={sub}>
        {actions}
      </PageHead>
      <p>page body</p>
    </AppShell>,
  )
}

describe("AppShell", () => {
  beforeEach(() => {
    vi.unstubAllGlobals()
    PATHNAME = "/dashboard"
  })

  it("builds the prototype's frame: rail, then .app > .topbar + .appwrap > .screenwrap > .screen", () => {
    const { container } = shell()
    const root = container.firstElementChild as HTMLElement
    expect(root.classList.contains("ct-root")).toBe(true)
    const rail = root.querySelector(":scope > aside.rail") as HTMLElement
    const app = root.querySelector(":scope > .app") as HTMLElement
    expect(rail).toBeTruthy()
    expect(app).toBeTruthy()
    expect(app.querySelector(":scope > .topbar")).toBeTruthy()
    const screen_ = app.querySelector(".appwrap > .screenwrap > main#ct-main") as HTMLElement
    expect(screen_).toBeTruthy()
    expect(screen_.classList.contains("screen")).toBe(true)
  })

  it("puts the page content in a main landmark", () => {
    shell()
    expect(within(screen.getByRole("main")).getByText("page body")).toBeTruthy()
  })

  // THE SECOND OF TASK 5'S THREE STRUCTURAL CORRECTIONS.
  it("puts the page head INSIDE the screen, above the page's own content", () => {
    const { container } = shell({ sub: "Hollywood · Aug 15 – 21" })
    const main = container.querySelector("main#ct-main") as HTMLElement
    const head = main.firstElementChild as HTMLElement
    expect(head.className).toBe("pagehead")
    expect(head.querySelector("h2")?.textContent).toBe("7 days to Aug 21")
    expect(head.querySelector("p.sub")?.textContent).toBe("Hollywood · Aug 15 – 21")
    // Not in the topbar, which is where it used to be.
    expect((container.querySelector(".topbar") as HTMLElement).querySelector("h2")).toBeNull()
  })

  it("puts the page's actions in .phactions inside .pagehead, not in the topbar", () => {
    const { container } = shell({ actions: <span data-testid="date-control" /> })
    expect(container.querySelector(".pagehead .phactions [data-testid=date-control]")).toBeTruthy()
    expect(container.querySelector(".topbar [data-testid=date-control]")).toBeNull()
  })

  // THE FIRST OF TASK 5'S THREE STRUCTURAL CORRECTIONS.
  it("puts the store switcher in the rail, not in the topbar", () => {
    const { container } = shell({ stores })
    expect(container.querySelector("aside.rail .rail__store")).toBeTruthy()
    expect(container.querySelector(".topbar .rail__store")).toBeNull()
  })

  it("names the main landmark with the page head's own heading", () => {
    // The heading LEVEL belongs to `.pagehead h2` — the selector that styles
    // it — so the landmark carries the naming instead.
    shell()
    const main = screen.getByRole("main")
    const heading = screen.getByRole("heading", { level: 2, name: "7 days to Aug 21" })
    expect(main.getAttribute("aria-labelledby")).toBe(heading.id)
    expect(heading.id).not.toBe("")
  })

  it("names the page in the sidebar, not in a trail, on a top-level page", () => {
    const { container } = shell({ stores })
    expect(container.querySelector(".crumbs")).toBeNull()
    expect(container.querySelector('.rail [aria-current="page"]')?.textContent).toContain("Overview")
  })

  it("gives the content column a floor of zero, so 390px does not scroll the document sideways", () => {
    // A bare `1fr` is `minmax(auto,1fr)`: its minimum is min-content, so the
    // widest table in the page pushes the whole grid — rail included — past
    // the viewport. Measured in a real browser at 390 before this.
    const { container } = shell()
    const root = container.firstElementChild as HTMLElement
    expect(root.className).toContain("grid-cols-[256px_minmax(0,1fr)]")
    // And the row, for the same reason vertically: with only an implicit
    // `auto` row the rail grew past `h-dvh` instead of scrolling inside it.
    expect(root.className).toContain("grid-rows-[minmax(0,1fr)]")
  })

  it("renders the rail's navigation", () => {
    shell()
    expect(screen.getByRole("navigation", { name: /sections/i })).toBeTruthy()
  })

  it("offers a skip link so a keyboard user can pass eighteen rail items", () => {
    shell()
    const skip = screen.getByRole("link", { name: /skip to content/i })
    expect(skip.getAttribute("href")).toBe("#ct-main")
  })

  it("EntryItem staggers by index when motion is allowed", () => {
    setReducedMotion(false)
    const { container } = render(
      <>
        <EntryItem index={0}><p>a</p></EntryItem>
        <EntryItem index={1}><p>b</p></EntryItem>
      </>,
    )
    const items = container.querySelectorAll("[data-entry-item]")
    expect((items[0] as HTMLElement).style.animationDelay).toBe("0ms")
    expect((items[1] as HTMLElement).style.animationDelay).toBe("36ms")
  })

  it("EntryItem emits no animation under reduced motion", () => {
    setReducedMotion(true)
    const { container } = render(<EntryItem index={3}><p>a</p></EntryItem>)
    const item = container.querySelector("[data-entry-item]") as HTMLElement
    expect(item.style.animationName).toBe("")
  })
})

describe("picking a store with something unsaved", () => {
  function Form({ storeId }: { storeId?: string }) {
    usePageChrome(storeId ? { storeId, storeName: "Hollywood" } : {})
    useLeaveGuard(true)
    return <p>half-typed form</p>
  }
  function pickGlendale(container: HTMLElement) {
    fireEvent.click(container.querySelector("aside.rail .rail__store button, aside.rail button.rail__store") as HTMLElement)
    fireEvent.click(screen.getAllByText("Glendale").at(-1) as HTMLElement)
  }
  const confirm = vi.fn(() => false)
  beforeEach(() => {
    vi.unstubAllGlobals()
    vi.stubGlobal("confirm", confirm)
    push.mockClear()
    confirm.mockClear()
    confirm.mockReturnValue(false)
  })

  it("asks first on a store's own page, and stays when told to", () => {
    PATHNAME = "/dashboard/stores/hollywood"
    const { container } = render(<AppShell stores={stores}><Form storeId="hollywood" /></AppShell>)
    pickGlendale(container)
    expect(confirm).toHaveBeenCalledOnce()
    expect(push).not.toHaveBeenCalled()

    confirm.mockReturnValue(true)
    pickGlendale(container)
    expect(push).toHaveBeenCalledOnce()
  })

  it("does not ask where the page stays and only its figures change", () => {
    PATHNAME = "/dashboard/menu"
    const { container } = render(<AppShell stores={stores}><Form /></AppShell>)
    pickGlendale(container)
    expect(confirm).not.toHaveBeenCalled()
    expect(push).toHaveBeenCalledOnce()
  })
})
