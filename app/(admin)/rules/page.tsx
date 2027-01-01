import { ButtonLink } from "@kaperkunde/ui/button"
import { Disclosure } from "@kaperkunde/ui/disclosure"

import { NoOrganization } from "@/components/issues/parts"
import { ArrivalSwitch } from "@/components/review/arrival-switch"
import { FindingsSwitch } from "@/components/review/findings-switch"
import { NextReview } from "@/components/review/next-review"
import { RulesEditor } from "@/components/review/rules-editor"
import { RunButton } from "@/components/review/run-button"
import { ScheduleForm } from "@/components/review/schedule-form"
import { TARGET } from "@/components/review/target"
import { UntrustedSwitch } from "@/components/review/untrusted-switch"
import { VerdictTable } from "@/components/review/verdict-table"
import { RuleHistory } from "@/components/rules/rule-history-of"
import { PageHeader } from "@/components/shared/page-header"
import { RelativeTime } from "@/components/shared/relative-time"
import {
  getReviewSchedule,
  getRules,
  listReviewRuns,
} from "@/lib/core/actions/review"
import { paths } from "@/lib/core/urls"
import { runQuery } from "@/lib/server/action"
import { TRIAGE_STAGE, UI, VERDICT } from "@/lib/strings/review"

/** By the keys of a run's counts: a kind, or "close:" and the reason. */
const labels: Record<string, string> = {
  fix: VERDICT.fix(),
  ask: VERDICT.ask,
  duplicate: VERDICT.duplicate(),
  human_review: VERDICT.human_review,
  hold: VERDICT.hold,
  ...Object.fromEntries(
    Object.entries(VERDICT.close).map(([why, label]) => [
      `close:${why}`,
      label,
    ]),
  ),
}

function counted(counts: Record<string, number>): string {
  return Object.entries(counts)
    .map(([kind, count]) => `${count} ${labels[kind] ?? kind}`)
    .join(", ")
}

export default async function RulesPage({
  searchParams,
}: {
  searchParams: Promise<{ app?: string }>
}) {
  const [rules, schedule, runs] = await Promise.all([
    runQuery(getRules, {}),
    runQuery(getReviewSchedule, {}),
    runQuery(listReviewRuns, { limit: 1 }),
  ])
  if (!rules.ok || !schedule.ok || !runs.ok) {
    return (
      <>
        <PageHeader title={UI.rules} />
        <NoOrganization />
      </>
    )
  }
  const wanted = (await searchParams).app
  const app = rules.apps.find((row) => row.slug === wanted) ?? rules.apps[0]
  const [last] = runs.runs

  return (
    <>
      <PageHeader
        title={UI.rules}
        description={UI.rulesHint}
        actions={<RunButton label={UI.runReviewer} />}
      />
      {schedule.off && (
        <p className="bg-warning-soft text-warning rounded-card p-3">
          {schedule.off}
        </p>
      )}
      <div className="grid items-start gap-4 lg:grid-cols-2">
        <RulesEditor
          title={UI.orgRules(rules.organization.name)}
          hint={UI.orgRulesHint}
          rules={rules.organization.rules}
        />
        {app && (
          <div className="flex min-w-0 flex-col gap-2">
            {rules.apps.length > 1 && (
              <nav className="flex flex-wrap gap-2" aria-label="App">
                {rules.apps.map((row) => (
                  <ButtonLink
                    key={row.slug}
                    href={`${paths.rules()}?app=${row.slug}`}
                    variant={row.slug === app.slug ? "default" : "secondary"}
                    className={TARGET}
                  >
                    {row.name}
                  </ButtonLink>
                ))}
              </nav>
            )}
            <RulesEditor
              key={app.slug}
              title={UI.appRules(app.name)}
              hint={UI.appRulesHint}
              rules={app.rules}
              app={app}
            />
          </div>
        )}
      </div>
      <RuleHistory kind="triage" />
      <div className="grid items-start gap-4 lg:grid-cols-2">
        <VerdictTable />
        <section className="border-border bg-card rounded-card flex flex-col gap-3 border p-4">
          <h2>{UI.schedule}</h2>
          <p className="text-muted-foreground">
            {UI.waitingCount(schedule.queued)}
          </p>
          <ArrivalSwitch on={schedule.onArrival} />
          <UntrustedSwitch on={rules.organization.askUntrusted} />
          <FindingsSwitch on={rules.organization.fixFindings} />
          <NextReview schedule={schedule} className={`${TARGET} self-start`} />
          <Disclosure
            title={UI.editSchedule}
            description={[
              UI.frequencies[schedule.frequency],
              schedule.frequency === "weekly" && UI.weekdays[schedule.weekday],
              schedule.frequency !== "manual" &&
                schedule.frequency !== "hourly" &&
                `${schedule.time} ${schedule.timezone}`,
              schedule.by === "sessions"
                ? UI.bys.sessions
                : (schedule.model ?? UI.defaultModel),
            ]
              .filter(Boolean)
              .join(" · ")}
          >
            <ScheduleForm schedule={schedule} />
          </Disclosure>
          {last && (
            <p>
              {UI.lastRun} · <RelativeTime date={last.startedAt} />
              <span className="text-muted-foreground block">
                {last.finishedAt
                  ? `${UI.decided(last.issuesReviewed)} · ${counted(last.counts)}`
                  : UI.stillRunning}
              </span>
              {last.error && (
                <span className="text-destructive block">
                  {TRIAGE_STAGE}: {last.error}
                </span>
              )}
            </p>
          )}
          <ButtonLink
            href={`${paths.issues()}?state=all`}
            variant="link"
            className={`${TARGET} self-start`}
          >
            {UI.seeVerdicts}
          </ButtonLink>
        </section>
      </div>
    </>
  )
}
