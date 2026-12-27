import { TestReportForm } from "@/components/intake/test-report-form"
import { RunReviewerButton } from "@/components/review/run-reviewer-button"
import { scheduleView } from "@/lib/core/review/schedule"
import { getDb } from "@/lib/db"
import { requireAdmin } from "@/lib/server/session"
import { testReport as words } from "@/lib/strings/intake"
import { NEXT } from "@/lib/strings/review"

export type TestReportCardProps = { appId: string }

/** Sends a test report and shows where it landed (wizard 03f, overview). */
export async function TestReportCard({ appId }: TestReportCardProps) {
  await requireAdmin()
  const app = await getDb().app.findUnique({
    where: { id: appId },
    include: { org: true },
  })
  if (!app) return null
  const { reviewFrequency, reviewOnArrival, reviewTime, reviewTimezone } =
    app.org
  const { nextAt, nextByHand } = scheduleView(app.org, new Date())
  const review = reviewOnArrival
    ? words.reviewOnArrival
    : nextByHand && nextAt
      ? words.reviewPlanned(NEXT.once(new Date(nextAt), reviewTimezone))
      : reviewFrequency === "manual"
        ? words.reviewManual
        : reviewFrequency === "hourly"
          ? words.reviewHourly
          : words.reviewNext(reviewTime, reviewTimezone)

  return (
    <TestReportForm
      appId={app.id}
      review={review}
      runNow={<RunReviewerButton orgId={app.orgId} />}
    />
  )
}
