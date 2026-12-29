import { Card, CardContent } from "@kaperkunde/ui/card"
import { Disclosure } from "@kaperkunde/ui/disclosure"
import { notFound } from "next/navigation"

import { PullCard } from "@/components/cards/show"
import { StateLine } from "@/components/cards/state-line"
import { Findings, WaitsForIssue } from "@/components/fix/findings"
import { FixerNote } from "@/components/fix/fixer-words"
import { RanOn } from "@/components/fix/ran-on"
import { ExternalLink } from "@/components/fix/safe-link"
import { WaitsForMachine, WaitsOutside } from "@/components/fix/waits-outside"
import { KeepFresh } from "@/components/pulls/keep-fresh"
import { Judged } from "@/components/pulls/pull-state"
import { StopRunButton } from "@/components/pulls/stop-run-button"
import { PageHeader } from "@/components/shared/page-header"
import { getPullRun } from "@/lib/core/actions/pulls"
import { isOver } from "@/lib/core/pulls/store"
import { pullRunViews } from "@/lib/core/state/runs"
import { paths } from "@/lib/core/urls"
import { getDb } from "@/lib/db"
import { runQuery } from "@/lib/server/action"
import { currentOrg, requireAdmin } from "@/lib/server/session"
import { FINDING } from "@/lib/strings/findings"
import { RUNS } from "@/lib/strings/fix"
import { PULLS } from "@/lib/strings/pulls"

export const dynamic = "force-dynamic"

const clock = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
  timeZone: "UTC",
  timeZoneName: "short",
})

export default async function PullRunPage({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  const [result, org] = await Promise.all([
    params.then(({ id }) => runQuery(getPullRun, { runId: id })),
    requireAdmin().then(currentOrg),
  ])
  if (!result.ok || !org) notFound()
  const { run } = result
  const view = (await pullRunViews(getDb(), org.id, [run.id])).get(run.id)
  const waits = run.blockedOn ?? run.error

  return (
    <>
      <PageHeader
        title={`${run.repo} #${run.number}`}
        back={{ href: paths.fixRuns(), label: RUNS.title }}
        actions={
          <>
            <ExternalLink href={run.sessionUrl}>{RUNS.session}</ExternalLink>
            {!isOver(run.state) &&
              run.state !== "merging" &&
              !run.permission && <StopRunButton runId={run.id} />}
          </>
        }
      />
      {!isOver(run.state) && <KeepFresh />}
      <div className="flex flex-col gap-1">
        <p className="wrap-anywhere">
          <bdi>{run.title}</bdi>
        </p>
        <p className="flex flex-wrap items-center gap-2">
          {view && !view.onCard && <StateLine state={view.state} />}
          <span className="text-muted-foreground text-sm wrap-anywhere">
            {[
              PULLS.into(run.base),
              run.askedBy ? PULLS.askedBy(run.askedBy) : null,
            ]
              .filter(Boolean)
              .join(" · ")}
          </span>
        </p>
        <RanOn ranOn={run.ranOn} />
        {run.judged && <Judged {...run.judged} />}
        {run.outcome && run.outcome !== run.judged?.reason && (
          <p className="wrap-anywhere">{run.outcome}</p>
        )}
        {waits &&
          !run.permission &&
          !run.waitingForIssue &&
          !run.block &&
          !isOver(run.state) && <p className="break-words">{waits}</p>}
      </div>

      {(view?.onCard || !isOver(run.state)) && (
        <PullCard repoId={run.repoId} number={run.number} />
      )}

      {run.waitingForIssue && (
        <WaitsForIssue issue={run.waitingForIssue}>
          {!isOver(run.state) && <FixerNote note={waits} step="fix" />}
        </WaitsForIssue>
      )}

      {run.waitsForMachine && <WaitsForMachine wait={run.waitsForMachine} />}

      {run.waitsOutside && <WaitsOutside wait={run.waitsOutside} />}

      <Findings
        title={FINDING.title}
        hint={FINDING.hint}
        findings={run.findings}
      />

      {run.note && (
        <Card>
          <CardContent className="flex flex-col gap-2">
            <h2>{PULLS.note}</h2>
            <p className="wrap-anywhere whitespace-pre-wrap">{run.note}</p>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardContent className="flex flex-col gap-3">
          <h2>{RUNS.timeline}</h2>
          <ol className="flex flex-col gap-3">
            {run.timeline.map((entry, index) => (
              <li key={index} className="border-border border-l-2 pl-3">
                <p className="font-medium">{entry.event}</p>
                <p className="text-muted-foreground text-sm wrap-anywhere">
                  {clock.format(new Date(entry.at))}
                  {entry.detail ? ` · ${entry.detail}` : ""}
                </p>
              </li>
            ))}
          </ol>
        </CardContent>
      </Card>

      {run.taskText && (
        <Card>
          <CardContent className="flex flex-col gap-3">
            <h2>{RUNS.given}</h2>
            <Disclosure title={RUNS.show}>
              <pre className="font-mono text-xs break-words whitespace-pre-wrap">
                {run.taskText}
              </pre>
            </Disclosure>
          </CardContent>
        </Card>
      )}
    </>
  )
}
