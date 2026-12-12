// Global vitest setup. `@testing-library/react`'s auto-cleanup only fires when
// it can detect a global `afterEach` (vitest's `test.globals` is off in this repo,
// since the existing tests import `describe`/`it`/etc. explicitly), so cleanup
// is wired explicitly here instead.
//
// Everything below loads only where there is a DOM. Vitest runs this file once
// per test file, and five in six of them (461 of 556 on 2026-12-11) run under
// the `node` environment, where none of it can be used: nothing is ever
// mounted, and no node test calls a DOM matcher. Loading it there anyway cost
// about 75 ms a file, 35 seconds of a run. See docs/ci-speed.md.
import { afterEach } from "vitest"

// Types only, erased at build: keeps the DOM matchers (toHaveAttribute,
// toBeVisible, …) on `expect` for tsc now that the real import is dynamic.
import type {} from "@testing-library/jest-dom/vitest"

if (typeof document !== "undefined") {
  const { cleanup } = await import("@testing-library/react")

  // DOM matchers. Imported once here rather than per file: every Counter
  // component test needs them, and a test that silently lacks a matcher fails
  // in a confusing way.
  await import("@testing-library/jest-dom/vitest")

  // Native modal <dialog> stand-in for jsdom (see the file).
  await import("./dialog-shim")

  afterEach(() => {
    cleanup()
  })
}
