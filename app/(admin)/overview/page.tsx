import { ButtonLink } from "@kaperkunde/ui/button"
import Link from "next/link"

import { FixerNote } from "@/components/fix/fixer-words"
import { RecentFixRuns } from "@/components/fix/recent-fix-runs"
import { TestReportCard } from "@/components/intake/test-report-card"
import { NoApp, NoOrganization } from "@/components/issues/parts"
import { OverviewPulls } from "@/components/pulls/overview-pulls"
import { AppChoice } from "@/components/review/app-choice"
import { ReviewActions } from "@/components/review/review-actions"
import { RunButton } from "@/components/review/run-button"
import { TARGET } from "@/components/review/target"
import { PageHeader } from "@/components/shared/page-header"
import { Pill } from "@/components/shared/pill"
import { SeverityBadge } from "@/components/shared/severity-badge"
import { getOverview, listReviewQueue } from "@/lib/core/actions/review"
import { paths } from "@/lib/core/urls"
import { ABANDON } from "@/lib/strings/fix"
import { runQuery } from "@/lib/server/action"
import { currentOrg, requireAdmin } from "@/lib/server/session"
import { UI } from "@/lib/strings/review"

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
          <section className={`${CARD} flex flex-col gap-3`}>
            <div>
              <h2 className="flex items-center gap-2">
                {UI.waitingTitle}
                {queue.total > 0 && <Pill tone="warning">{queue.total}</Pill>}
              </h2>
              <p className="text-muted-foreground text-xs">
                {queue.total > 0 ? UI.waitingHint : UI.nothingWaits}
              </p>
            </div>
            <ul className="flex flex-col">
              {queue.items.map((item) => (
                <li
                  key={item.number}
                  className="border-border flex flex-col gap-2 border-t py-3 md:flex-row md:items-center md:justify-between"
                >
                  <div className="min-w-0">
                    <Link
                      href={paths.issue(item.number)}
                      className="font-semibold break-words hover:underline"
                    >
                      #{item.number} {item.title}
                    </Link>{" "}
                    <SeverityBadge severity={item.severity} />
                    <p className="text-muted-foreground text-xs">
                      {item.appName}
                    </p>
                    {item.suggestion && (
                      <p className="mt-1">
                        <Pill tone="primary">{item.suggestion}</Pill>
                      </p>
                    )}
                    <p className="mt-1 break-words">
                      {item.appChoice?.reason ?? item.verdict?.reasoning}
                    </p>
                    {item.question && (
                      <p className="mt-1 font-semibold">
                        {ABANDON.waitingTitle}
                      </p>
                    )}
                    <FixerNote
                      note={item.fixerNote}
                      step={item.fixerNoteStep}
                      question={item.question}
                    />
                  </div>
                  {item.appChoice ? (
                    <AppChoice
                      number={item.number}
                      suggested={item.appChoice.suggested}
                      apps={item.appChoice.apps}
                    />
                  ) : (
                    <ReviewActions
                      question={item.question}
                      number={item.number}
                      recommended={item.recommended}
                      fixRepos={item.fixRepos}
                    />
                  )}
                </li>
              ))}
            </ul>
          </section>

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
