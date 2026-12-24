import { ChecksHead } from "../checks-ui"
import { ReportSkeleton } from "./report-skeleton"

/** The tabs stay put and the report's outline holds its place while it loads. */
export default function Loading() {
  return (
    <>
      <ChecksHead sub="What the checks say" />
      <ReportSkeleton />
    </>
  )
}
