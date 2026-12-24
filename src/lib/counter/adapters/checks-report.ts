import { classify, guardSection, lazy, type StreamedSections } from "@/lib/counter/adapters/types"
import type { SectionData } from "@/lib/counter/section-data"
import { loadReport } from "@/lib/checks/report-load"
import type { ReportPayload } from "@/lib/checks/report-view"
import { todayLA } from "@/lib/checks/time"

/**
 * Store checks, Checks report. One read of the widest span (30 days, and the
 * 30 before for the change), every store. The page's 7, 14 and 30 days, its
 * stores and its tabs are all worked out from it in the browser
 * (`src/lib/checks/report-view.ts`), so none of them comes back here.
 */

const DAYS = 30

export type ChecksReportSections = { report: SectionData<ReportPayload> }

export function getChecksReportSectionPromises(opts: { accountId: string; now?: Date }): StreamedSections<ChecksReportSections> {
  const now = opts.now ?? new Date()
  return {
    report: lazy(() =>
      guardSection(
        classify(async () => (await loadReport({ accountId: opts.accountId, to: todayLA(now), days: DAYS, priorDays: DAYS, now })).payload, {
          retryAction: "checks.report",
          isEmpty: (d) => d.stores.length === 0,
          emptyReason: "no_stores",
        }),
        "checks.report",
      ),
    ),
  }
}
