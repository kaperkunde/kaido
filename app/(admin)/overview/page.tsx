import { ButtonLink } from "@kaperkunde/ui/button"

import { FixerPause } from "@/components/fix/fixer-pause"
import { RecentFixRuns } from "@/components/fix/recent-fix-runs"
import { TestReportCard } from "@/components/intake/test-report-card"
import { NoApp, NoOrganization } from "@/components/issues/parts"
import { OverviewMain } from "@/components/main/overview-main"
import { OverviewPulls } from "@/components/pulls/overview-pulls"
import { RunButton } from "@/components/review/run-button"
import { TARGET } from "@/components/review/target"
import { PageHeader } from "@/components/shared/page-header"
import { getOverview, listReviewQueue } from "@/lib/core/actions/review"
import { paths } from "@/lib/core/urls"
import { runQuery } from "@/lib/server/action"
import { currentOrg, requireAdmin } from "@/lib/server/session"
import { NEXT, QUEUE, TRIAGE_STAGE, UI } from "@/lib/strings/review"

const CARD = "border-border bg-card rounded-card border p-4"

export default async function OverviewPage() {
  const org = await currentOrg(await requireAdmin())
  const [summary, queue] = await Promise.all([
    runQuery(getOverview, {}),
    runQuery(listReviewQueue, {}),
  ])
  if (!org || !summary.ok || !queue.ok) {
    return (
      <>
        <PageHeader title={UI.overview} />
        <NoOrganization />
      </>
    )
  }
  const [firstApp] = summary.apps
  const { schedule } = summary
  const planned =
    schedule.nextByHand && schedule.nextAt
      ? NEXT.once(new Date(schedule.nextAt), schedule.timezone)
      : null
  const counters = [
    [summary.newIssues, UI.counters.newIssues],
    [summary.maybeDuplicates, UI.counters.maybeDuplicates],
    [summary.fixRunsInProgress, UI.counters.fixRuns],
    [
      schedule.onArrival
        ? UI.counters.onArrival
        : planned
          ? planned
          : schedule.frequency === "manual"
            ? UI.counters.onDemand
            : schedule.time,
      UI.counters.nextReview,
    ],
  ] as const

  return (
    <>
      <PageHeader
        title={UI.overview}
        description={`${summary.organization} · ${UI.summary(summary.apps.length, summary.repositories)}`}
        actions={<RunButton label={UI.runReviewer} />}
      />
      {!firstApp ? (
        <>
          <NoApp />
          <OverviewMain />
          <OverviewPulls />
        </>
      ) : (
        <>
          {queue.total > 0 ? (
            <ButtonLink
              href={paths.issues()}
              size="lg"
              className="min-h-11 self-start"
            >
              {QUEUE.open(queue.total)}
            </ButtonLink>
          ) : (
            <p className="text-muted-foreground">{UI.nothingWaits}</p>
          )}

          {/* Plain text: nothing here waits for you, so nothing looks it. */}
          <p className="text-muted-foreground">
            {counters.map(([value, label]) => `${label}: ${value}`).join(" · ")}
          </p>

          <FixerPause />

          <OverviewMain />
          <OverviewPulls />

          <RecentFixRuns orgId={org.id} limit={5} />

          <section className={`${CARD} flex flex-col gap-2`}>
            <h2>{TRIAGE_STAGE}</h2>
            <p>
              {schedule.onArrival && `${UI.onArrivalNow} `}
              {UI.every[schedule.frequency]}
              {schedule.frequency !== "manual" &&
                ` · ${schedule.time} (${schedule.timezone})`}
              . {planned && `${NEXT.next}: ${planned}. `}
              {UI.queued(summary.queuedForReview)}
            </p>
            <ButtonLink
              href={paths.rules()}
              variant="link"
              className={`${TARGET} self-start px-0`}
            >
              {UI.editSchedule}
            </ButtonLink>
          </section>

          <details className={CARD}>
            <summary className="flex min-h-11 cursor-pointer items-center font-semibold md:min-h-0">
              {UI.sendTest}
            </summary>
            <div className="mt-3">
              <TestReportCard appId={firstApp.id} />
            </div>
          </details>
        </>
      )}
    </>
  )
}
