import type { Instrumentation } from "next"

/**
 * Next instrumentation hook. Runs once per server process start.
 *
 * Four things land in `ErrorEvent` (the error log on Monitoring) from here:
 *   - uncaught process errors (`attachNodeErrorHandlers`),
 *   - every request Next itself caught failing — a page that would not
 *     render, a server action or API route that threw (`onRequestError`),
 *   - a single section of a page that failed while the rest still showed
 *     (`classify` and `guardSection` report through the recorder below),
 *   - an error the app caught, logged and carried on from (`handled-errors`).
 * `/api/cron/monitoring/live-errors` turns them into issues for the agents.
 * Before this, the last three went only to Vercel's runtime log, which keeps an
 * hour on the current plan, so a page that broke overnight left no trace.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return

  const { attachNodeErrorHandlers } = await import("@/lib/monitoring/node-handlers")
  attachNodeErrorHandlers()

  const [{ recordError }, { installServerErrorRecorder }, { createDedupe, ERROR_DEDUPE_MS }, { waitUntil }] =
    await Promise.all([
      import("@/lib/monitoring/errors"),
      import("@/lib/monitoring/server-error-hook"),
      import("@/lib/monitoring/error-dedupe"),
      import("@vercel/functions"),
    ])
  const shouldRecord = createDedupe(ERROR_DEDUPE_MS)
  installServerErrorRecorder((report) => {
    const where = report.route ?? String(report.metadata?.section ?? "")
    const digest = String(report.metadata?.digest ?? "")
    if (!shouldRecord(`${report.source}|${where}|${report.message}|${digest}`)) return
    const written = recordError(report)
    // Most reporters do not wait. Hold the instance open so the row lands.
    try {
      waitUntil(written)
    } catch {
      // Outside a request there is nothing to hold; the write still runs.
    }
    return written
  })

  if (process.env.NODE_ENV === "production") {
    const [{ captureHandledErrors }, { reportServerError }] = await Promise.all([
      import("@/lib/monitoring/handled-errors"),
      import("@/lib/monitoring/server-error-hook"),
    ])
    captureHandledErrors(({ tag, detail, message, stack }) => {
      void reportServerError({ source: "log", message, stack, metadata: { tag, detail } })
    })
  }

  // Usage counting (docs/superpowers/specs/2026-11-27-usage-monitoring-design.md).
  // Last, and unable to stop the server starting: `USAGE_METER=0` turns it off.
  if (process.env.USAGE_METER !== "0") {
    try {
      const { registerUsageTracer } = await import("@/lib/usage/tracer")
      registerUsageTracer()
    } catch (error) {
      console.warn("[usage] tracer not registered", error)
    }
  }
}

const ROUTE_SOURCE = {
  render: "render",
  route: "api",
  action: "server-action",
  proxy: "proxy",
} as const

export const onRequestError: Instrumentation.onRequestError = async (error, request, context) => {
  if (process.env.NEXT_RUNTIME !== "nodejs") return
  const { reportServerError } = await import("@/lib/monitoring/server-error-hook")
  const err = error instanceof Error ? error : new Error(String(error))
  await reportServerError({
    source: ROUTE_SOURCE[context.routeType] ?? "render",
    route: request.path.split("?")[0] ?? request.path,
    method: request.method,
    message: err.message,
    stack: err.stack ?? null,
    metadata: {
      routePath: context.routePath,
      routerKind: context.routerKind,
      digest: (err as Error & { digest?: string }).digest ?? null,
    },
  })
}
