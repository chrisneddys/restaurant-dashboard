/**
 * Puts errors the app caught and carried on from into the error log.
 *
 * About 140 places catch a failure, `console.error` it (most through
 * `logger.error`) and answer something tidy: a save that says "try again", a
 * chat turn that did not store, a photo that did not upload. Nothing threw, so
 * `onRequestError` never saw them, and Vercel's log keeps an hour. They are
 * the failures a person meets and nobody else hears about.
 *
 * Listening on `console.error` covers them all, including the next one
 * someone writes. Installed once by `src/instrumentation.ts`, in production.
 */

export interface HandledError {
  /** The fixed words the code logged: "[checks.submit] report email failed". */
  tag: string
  /** The caught error's own message, or "" when only words were logged. */
  detail: string
  message: string
  stack: string | null
}

/**
 * Never recorded: the recorder's own failures (that would loop), and lines
 * whose failure is recorded by the code that logged it.
 */
const SKIP = /^(?:\[(?:record-error|job-alerts|client-error|cron\.staleness|usage)\]|prisma:)/

/**
 * Node's own notices ("(node:7) ExperimentalWarning: ..."), printed through
 * `console.error` once per server start. Nothing failed.
 */
const NODE_NOTICE = /^\(node:\d+\) (?:\[[A-Z0-9]+\] )?(?:Experimental|Deprecation)Warning\b/

/** What a `console.error` call says, or null when it is not one of ours to record. */
export function handledErrorOf(args: readonly unknown[]): HandledError | null {
  const first = args[0]
  // Ours always lead with words. Next prints request errors as "⨯ ..." or as a
  // bare Error, and has already handed those to `onRequestError`.
  if (typeof first !== "string") return null
  const tag = first.replace(/\u001b\[[0-9;]*m/g, "").trim()
  if (!tag || /^[⨯⚠]/.test(tag) || SKIP.test(tag) || NODE_NOTICE.test(tag)) return null

  let detail = ""
  let stack: string | null = null
  for (const arg of args.slice(1)) {
    const err = causeIn(arg)
    if (!err) continue
    if (isSignal(err)) return null
    detail = String(err.message).slice(0, 4000)
    stack = typeof err.stack === "string" ? err.stack : null
    break
  }
  return { tag: tag.slice(0, 300), detail, message: detail ? `${tag} ${detail}` : tag, stack }
}

type ErrorLike = { message: unknown; stack?: unknown; digest?: unknown }

/** The error in a log argument: itself, or under `err`/`error`, or an object carrying a `message`. */
function causeIn(arg: unknown): ErrorLike | null {
  if (arg instanceof Error) return arg
  if (typeof arg !== "object" || arg === null) return null
  const o = arg as Record<string, unknown>
  for (const inner of [o.err, o.error]) if (inner instanceof Error) return inner
  return typeof o.message === "string" ? (o as ErrorLike) : null
}

/** A redirect or not-found on its way through a catch block. */
function isSignal(err: ErrorLike): boolean {
  return typeof err.digest === "string" && /^(?:NEXT_|DYNAMIC_SERVER_USAGE|BAILOUT_)/.test(err.digest)
}

const FLAG = "__handledErrorsCaptured__"

export function captureHandledErrors(record: (e: HandledError) => void): void {
  const g = globalThis as Record<string, unknown>
  if (g[FLAG]) return
  g[FLAG] = true
  const print = console.error
  console.error = (...args: unknown[]) => {
    print.apply(console, args)
    try {
      const handled = handledErrorOf(args)
      if (handled) record(handled)
    } catch {
      // Logging must never become the failure.
    }
  }
}
