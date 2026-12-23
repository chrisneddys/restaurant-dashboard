import { afterEach, describe, expect, it, vi } from "vitest"
import { captureHandledErrors, handledErrorOf } from "@/lib/monitoring/handled-errors"

describe("handledErrorOf", () => {
  it("reads the caught error wherever the call put it", () => {
    const e = new Error("disk full")
    for (const arg of [e, { key: "k", err: e }, { id: 1, message: "disk full" }]) {
      expect(handledErrorOf(["[photo] upload failed", arg])).toMatchObject({
        tag: "[photo] upload failed",
        detail: "disk full",
        message: "[photo] upload failed disk full",
      })
    }
    expect(handledErrorOf(["[voice] OPENAI_API_KEY is not set"])).toMatchObject({ detail: "", stack: null })
  })

  it("passes over Next's own lines, the recorder's own failures and redirects", () => {
    expect(handledErrorOf([new Error("x")])).toBeNull()
    expect(handledErrorOf([" \u001b[31m⨯\u001b[39m", new Error("x")])).toBeNull()
    expect(handledErrorOf(["[record-error] write failed", new Error("db")])).toBeNull()
    expect(handledErrorOf(["(node:7) ExperimentalWarning: vm.USE_MAIN_CONTEXT_DEFAULT_LOADER is an experimental feature"])).toBeNull()
    expect(handledErrorOf(["(node:7) [DEP0040] DeprecationWarning: The `punycode` module is deprecated."])).toBeNull()
    expect(handledErrorOf(["(node:7) UnhandledPromiseRejectionWarning: Error: db down"])).not.toBeNull()
    expect(handledErrorOf(["prisma:error \nInvalid"])).toBeNull()
    expect(handledErrorOf(["[a] failed", Object.assign(new Error("NEXT_REDIRECT"), { digest: "NEXT_REDIRECT;x" })])).toBeNull()
  })
})

describe("captureHandledErrors", () => {
  const real = console.error
  afterEach(() => {
    console.error = real
    delete (globalThis as Record<string, unknown>).__handledErrorsCaptured__
  })

  it("still prints, records once per call, installs once and never throws", () => {
    const print = vi.fn()
    console.error = print
    const record = vi.fn(() => {
      throw new Error("db down")
    })
    captureHandledErrors(record)
    captureHandledErrors(record)
    expect(() => console.error("[a] failed", new Error("why"))).not.toThrow()
    expect(print).toHaveBeenCalledTimes(1)
    expect(record).toHaveBeenCalledTimes(1)
  })
})
