import { ButtonLink } from "@kaperkunde/ui/button"
import Link from "next/link"

import { FixerCard } from "@/components/cards/show"
import { WorkCards } from "@/components/cards/work-card"
import { RecentFixRuns } from "@/components/fix/recent-fix-runs"
import { TestReportCard } from "@/components/intake/test-report-card"
import { NoApp, NoOrganization } from "@/components/issues/parts"
import { OverviewMain } from "@/components/main/overview-main"
import { OverviewPulls } from "@/components/pulls/overview-pulls"
import { RunButton } from "@/components/review/run-button"
import { TARGET } from "@/components/review/target"
import { PageHeader } from "@/components/shared/page-header"
import { getOverview } from "@/lib/core/actions/review"
import { issueCardsForYou } from "@/lib/core/cards/read"
import { paths } from "@/lib/core/urls"
import { getDb } from "@/lib/db"
import { runQuery } from "@/lib/server/action"
import { currentOrg, requireAdmin } from "@/lib/server/session"
import { NEXT, QUEUE, TRIAGE_STAGE, UI } from "@/lib/strings/review"

/** The oldest ones. A link below them leads to the others. */
const SHOWN = 5

const CARD = "border-border bg-card rounded-card border p-4"

export default async function OverviewPage() {
  const org = await currentOrg(await requireAdmin())
  const [summary, waiting] = await Promise.all([
    runQuery(getOverview, {}),
    org ? issueCardsForYou(getDb(), org.id, SHOWN) : null,
  ])
  if (!org || !summary.ok || !waiting) {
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
          {waiting.total > 0 ? (
            <section className="flex flex-col gap-2">
              <div className="flex items-center justify-between gap-3">
                <h2>{QUEUE.count(waiting.total)}</h2>
                <Link
                  href={paths.issues()}
                  className="text-primary inline-flex min-h-11 items-center text-sm font-medium hover:underline"
                >
                  {QUEUE.all}
                </Link>
              </div>
              <WorkCards cards={waiting.cards} />
              {waiting.total > waiting.cards.length && (
                <Link
                  href={`${paths.issues()}?state=needs_you`}
                  className="text-primary inline-flex min-h-11 items-center self-start text-sm font-medium hover:underline"
                >
                  {QUEUE.moreNeedYou(waiting.total - waiting.cards.length)}
                </Link>
              )}
            </section>
          ) : (
            <p className="text-muted-foreground">{UI.nothingWaits}</p>
          )}

          {/* Plain text: nothing here waits for you, so nothing looks it. */}
          <p className="text-muted-foreground">
            {counters.map(([value, label]) => `${label}: ${value}`).join(" · ")}
          </p>

          <FixerCard />

          <OverviewMain above={waiting.cards.map(({ key }) => key)} />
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
