import { Card, CardContent } from "@kaperkunde/ui/card"
import { Disclosure } from "@kaperkunde/ui/disclosure"
import { notFound } from "next/navigation"

import { Findings, WaitsForIssue } from "@/components/fix/findings"
import { FixerNote } from "@/components/fix/fixer-words"
import { PermissionCard } from "@/components/fix/permission-card"
import { ExternalLink } from "@/components/fix/safe-link"
import { WaitsForMachine, WaitsOutside } from "@/components/fix/waits-outside"
import { BlockCard } from "@/components/pulls/block-card"
import { KeepFresh } from "@/components/pulls/keep-fresh"
import { Judged, PullStatePill } from "@/components/pulls/pull-state"
import { StopRunButton } from "@/components/pulls/stop-run-button"
import { PageHeader } from "@/components/shared/page-header"
import { getPullRun } from "@/lib/core/actions/pulls"
import { isOver } from "@/lib/core/pulls/store"
import { paths } from "@/lib/core/urls"
import { runQuery } from "@/lib/server/action"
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
  const result = await runQuery(getPullRun, { runId: (await params).id })
  if (!result.ok) notFound()
  const { run } = result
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
          <PullStatePill state={run.state} outOfUsage={run.outOfUsage} />
          <span className="text-muted-foreground text-sm wrap-anywhere">
            {[
              PULLS.into(run.base),
              run.askedBy ? PULLS.askedBy(run.askedBy) : null,
            ]
              .filter(Boolean)
              .join(" · ")}
          </span>
        </p>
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

      {run.block && (
        <BlockCard
          block={run.block}
          repoId={run.repoId}
          runId={isOver(run.state) ? null : run.id}
        />
      )}

      {run.permission && (
        <PermissionCard
          pull
          runId={run.id}
          asked={run.permission}
          sessionUrl={run.sessionUrl}
        />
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
