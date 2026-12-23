import { ButtonLink } from "@kaperkunde/ui/button"

import { RecentFixRuns } from "@/components/fix/recent-fix-runs"
import { TestReportCard } from "@/components/intake/test-report-card"
import { NoApp, NoOrganization } from "@/components/issues/parts"
import { OverviewPulls } from "@/components/pulls/overview-pulls"
import { RunButton } from "@/components/review/run-button"
import { TARGET } from "@/components/review/target"
import { PageHeader } from "@/components/shared/page-header"
import { getOverview, listReviewQueue } from "@/lib/core/actions/review"
import { paths } from "@/lib/core/urls"
import { runQuery } from "@/lib/server/action"
import { currentOrg, requireAdmin } from "@/lib/server/session"
import { QUEUE, UI } from "@/lib/strings/review"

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
  const counters = [
    [summary.newIssues, UI.counters.newIssues],
    [summary.maybeDuplicates, UI.counters.maybeDuplicates],
    [summary.fixRunsInProgress, UI.counters.fixRuns],
    [
      schedule.frequency === "manual" ? UI.counters.onDemand : schedule.time,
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

          <dl className="grid grid-cols-2 gap-3 md:grid-cols-4">
            {counters.map(([value, label]) => (
              <div key={label} className={`${CARD} flex flex-col`}>
                <dd className="font-heading text-2xl font-bold">{value}</dd>
                <dt className="text-muted-foreground text-xs">{label}</dt>
              </div>
            ))}
          </dl>

          <OverviewPulls />

          <RecentFixRuns orgId={org.id} limit={5} />

          <section className={`${CARD} flex flex-col gap-2`}>
            <h2>AI issue reviewer</h2>
            <p>
              {UI.every[schedule.frequency]}
              {schedule.frequency !== "manual" &&
                ` · ${schedule.time} (${schedule.timezone})`}
              . {UI.queued(summary.queuedForReview)}
            </p>
            <div className="flex flex-wrap items-start gap-2">
              <RunButton variant="outline" />
              <ButtonLink
                href={paths.rules()}
                variant="ghost"
                className={TARGET}
              >
                {UI.editSchedule}
              </ButtonLink>
            </div>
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
