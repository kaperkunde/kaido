import { Card, CardContent } from "@kaperkunde/ui/card"
import { Disclosure } from "@kaperkunde/ui/disclosure"
import { notFound } from "next/navigation"

import { CloseOrCancel } from "@/components/fix/close-or-cancel"
import { WaitsForMachine, WaitsOutside } from "@/components/fix/waits-outside"
import { Findings, WaitsForIssue } from "@/components/fix/findings"
import { FixerPause } from "@/components/fix/fixer-pause"
import { FixerAsk } from "@/components/fix/fixer-ask"
import { FixerNote } from "@/components/fix/fixer-words"
import { PermissionCard } from "@/components/fix/permission-card"
import { TestResult } from "@/components/fix/test-result"
import { RunActions } from "@/components/fix/run-actions"
import { ExternalLink } from "@/components/fix/safe-link"
import { LinkedPulls } from "@/components/pulls/linked-pulls"
import { landingsOf } from "@/components/review/landings"
import { WaitingDecision } from "@/components/review/waiting-decision"
import { PageHeader } from "@/components/shared/page-header"
import { Pill } from "@/components/shared/pill"
import { ToolsAsked } from "@/components/pcp/tools-asked"
import { FixStateBadge } from "@/components/shared/status-badge"
import { getFixRun, getFixSetup } from "@/lib/core/actions/fix"
import { getIssue } from "@/lib/core/actions/review"
import { isFinal } from "@/lib/core/fix/states"
import { paths } from "@/lib/core/urls"
import { runQuery } from "@/lib/server/action"
import { FINDING } from "@/lib/strings/findings"
import {
  ABANDON,
  DELIVERY,
  OUTCOMES,
  REPRODUCE,
  RUNS,
  STRATEGY,
  WAIT,
  WAIT_PULL,
} from "@/lib/strings/fix"
import { trustCopy } from "@/lib/strings/trust"

export const dynamic = "force-dynamic"

const clock = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
  timeZone: "UTC",
  timeZoneName: "short",
})

function duration(from: string, to: string | null): string {
  const end = to ? new Date(to).getTime() : Date.now()
  const minutes = Math.max(0, Math.round((end - Date.parse(from)) / 60_000))
  const hours = Math.floor(minutes / 60)
  const text = hours ? `${hours} h ${minutes % 60} min` : `${minutes} min`
  return to ? text : `${text} ${RUNS.soFar}`
}

const Row = ({
  label,
  children,
}: {
  label: string
  children: React.ReactNode
}) => (
  <div className="flex flex-wrap items-center justify-between gap-x-3">
    <dt className="text-muted-foreground">{label}</dt>
    <dd className="min-w-0 break-all">{children}</dd>
  </div>
)

/** The task of one session, exactly as sent. */
const Given = ({ title, task }: { title: string; task: string | null }) => (
  <>
    <h2>{title}</h2>
    {task ? (
      <>
        <p className="text-muted-foreground text-sm">{RUNS.givenNote}</p>
        <Disclosure title={RUNS.show}>
          <pre className="font-mono text-xs break-words whitespace-pre-wrap">
            {task}
          </pre>
        </Disclosure>
      </>
    ) : (
      <p className="text-muted-foreground">{RUNS.givenNothing}</p>
    )}
  </>
)

export default async function FixRunPage({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  const result = await runQuery(getFixRun, { runId: (await params).id })
  if (!result.ok) notFound()
  const { run } = result
  // Its question is answered here too, as on the issue.
  const issue =
    run.ask && run.question === "waiting"
      ? await runQuery(getIssue, { number: run.issueNumber })
      : null
  const asking =
    issue?.ok && issue.awaiting?.askedBy?.runId === run.id ? issue : null
  const note = run.blockedOn ?? run.error
  // startedAt moves on a retry or a resume: count from the first session.
  const began =
    run.timeline.find((entry) => entry.event === "Session started")?.at ??
    run.startedAt

  return (
    <>
      <PageHeader
        title={`Fix run #${run.number}`}
        back={{ href: paths.fixRuns(), label: RUNS.title }}
        description={`${RUNS.issue} #${run.issueNumber} · ${run.repo}`}
        actions={
          <>
            <ExternalLink href={run.sessionUrl}>{RUNS.session}</ExternalLink>
            <RunActions
              runId={run.id}
              // One that asks or waits has its own, beside what it says.
              canStop={
                !isFinal(run.state) &&
                run.question !== "waiting" &&
                !run.permission &&
                !run.waitsOutside
              }
              canRetry={run.state === "failed" || run.state === "cancelled"}
              canStart={
                run.state === "queued" &&
                (run.waitingFor ??
                  run.waitingForIssue ??
                  run.waitingForPull ??
                  run.waitingForTools) !== null
              }
            />
          </>
        }
      />
      {(run.state === "queued" || run.state === "starting") &&
        !run.waitingFor &&
        !run.waitingForIssue &&
        !run.waitingForPull &&
        !run.waitingForTools && <FixerPause />}
      <div className="flex flex-col gap-1">
        <p className="flex flex-wrap items-center gap-2">
          <FixStateBadge
            state={run.state}
            step={run.step}
            question={run.question}
            outOfUsage={run.outOfUsage}
            waitingFor={run.waitingFor}
            waitingForIssue={run.waitingForIssue}
            waitingForPull={run.waitingForPull}
            waitingForTools={run.waitingForTools}
            waitsForMachine={run.waitsForMachine}
            waitsForTurn={run.waitsForTurn}
            waitsForPermission={run.waitsForPermission}
          />
          {run.trustedBy && (
            <Pill tone="success">
              {trustCopy.chip}: {run.trustedBy}
            </Pill>
          )}
          <span className="text-muted-foreground text-sm">
            {run.reproduceOnly ? (
              REPRODUCE.hint
            ) : (
              <>
                {RUNS.strategy}: {STRATEGY[run.strategy].short}
                {run.deliveryByRules && `, ${DELIVERY.byRules}`}
              </>
            )}
          </span>
        </p>
        {note && !run.permission && !isFinal(run.state) && (
          <p className="break-words">{note}</p>
        )}
      </div>

      {run.permission && (
        <PermissionCard
          runId={run.id}
          asked={run.permission}
          sessionUrl={run.sessionUrl}
        />
      )}

      <ToolsAsked fixRunId={run.id} />

      {asking && (
        <WaitingDecision
          detail={asking}
          repos={landingsOf(await runQuery(getFixSetup, {}))}
        />
      )}

      {run.waitingFor && (
        <Card>
          <CardContent className="flex flex-col gap-2">
            <h2>
              {run.state === "queued"
                ? WAIT.title(
                    run.waitingFor.issueNumber,
                    run.waitingFor.until === "pull_request",
                  )
                : WAIT.ready(run.waitingFor.issueNumber)}
            </h2>
            <p className="text-muted-foreground text-sm">
              {WAIT.since} {clock.format(new Date(run.waitingFor.since))}.{" "}
              {WAIT.itself}
            </p>
            {run.state === "queued" && (
              <FixerNote note={run.waitNote} step={run.step} />
            )}
          </CardContent>
        </Card>
      )}

      {run.waitingForIssue && (
        <WaitsForIssue issue={run.waitingForIssue}>
          <FixerNote note={run.waitNote} step={run.step} />
        </WaitsForIssue>
      )}

      {run.waitingForPull && (
        <Card>
          <CardContent className="flex flex-col gap-2">
            <h2>{WAIT_PULL.title(run.waitingForPull.number)}</h2>
            <p className="text-muted-foreground text-sm">
              {WAIT.since} {clock.format(new Date(run.waitingForPull.since))}.{" "}
              {WAIT_PULL.itself}
            </p>
            <FixerNote note={run.waitNote} step={run.step} />
          </CardContent>
        </Card>
      )}

      {run.waitsForMachine && <WaitsForMachine wait={run.waitsForMachine} />}

      {run.waitsOutside && (
        <WaitsOutside wait={run.waitsOutside}>
          <CloseOrCancel
            number={run.issueNumber}
            runId={run.id}
            advice={null}
          />
        </WaitsOutside>
      )}

      <Findings
        title={FINDING.title}
        hint={FINDING.hint}
        findings={run.findings}
      />

      <LinkedPulls fixRunId={run.id} />

      <Card>
        <CardContent className="flex flex-col gap-3">
          <h2>{RUNS.timeline}</h2>
          <ol className="flex flex-col gap-3">
            {run.timeline.map((entry, index) => (
              <li key={index} className="border-border border-l-2 pl-3">
                <p className="font-medium">{entry.event}</p>
                <p className="text-muted-foreground text-sm break-words">
                  {clock.format(new Date(entry.at))}
                  {entry.detail ? ` · ${entry.detail}` : ""}
                </p>
              </li>
            ))}
          </ol>
        </CardContent>
      </Card>

      <Card>
        <CardContent className="flex flex-col gap-3">
          <h2>{RUNS.result}</h2>
          <dl className="flex flex-col gap-2">
            <Row label={RUNS.pullRequest}>
              <ExternalLink href={run.prUrl}>
                {run.repo}#{run.prNumber} ↗
              </ExternalLink>
              {!run.prUrl && "—"}
            </Row>
            <Row label={RUNS.branch}>
              <span className="font-mono">{run.branch ?? "—"}</span>
            </Row>
            <Row label={RUNS.ci}>{run.ciState ?? "—"}</Row>
            <Row label={RUNS.outcome}>{run.outcome ?? RUNS.pending}</Row>
            {began && (
              <Row label={RUNS.duration}>{duration(began, run.finishedAt)}</Row>
            )}
          </dl>
          {run.testResult && (
            <TestResult
              result={run.testResult}
              branch={run.testBranch}
              note={run.testNote}
            />
          )}
          {run.abandonReason && !asking && (
            <div>
              {run.question ? (
                <p className="font-semibold">
                  {run.question === "waiting"
                    ? ABANDON.waitingTitle
                    : ABANDON.question[run.question]}
                </p>
              ) : (
                <>
                  <p className="text-muted-foreground text-sm">
                    {ABANDON.title}
                  </p>
                  <p className="font-semibold">
                    {ABANDON.reason[run.abandonReason]}
                  </p>
                </>
              )}
              {run.ask && <FixerAsk ask={run.ask} />}
              <FixerNote
                note={run.abandonNote}
                step={run.step}
                question={run.question === "waiting"}
                folded={run.ask !== null}
              />
              {run.question === "waiting" && !run.reproduceOnly && (
                <div className="mt-2">
                  <CloseOrCancel
                    number={run.issueNumber}
                    runId={run.id}
                    advice={run.closeAdvice}
                  />
                </div>
              )}
            </div>
          )}
          {run.waitNote &&
            !run.waitingForIssue &&
            !run.waitingForPull &&
            !(run.waitingFor && run.state === "queued") && (
              <div>
                <h3 className="font-semibold">{WAIT.waited}</h3>
                <FixerNote note={run.waitNote} step={run.step} />
              </div>
            )}
          {run.mergeNote && (
            <div>
              <h3 className="font-semibold">{RUNS.mergeNote}</h3>
              <FixerNote note={run.mergeNote} step="fix" />
            </div>
          )}
          {run.summary && (
            <div>
              <p className="text-muted-foreground text-sm">{RUNS.said}</p>
              <p className="break-words">{run.summary}</p>
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardContent className="flex flex-col gap-3">
          {run.testTaskText && (
            <Given title={RUNS.givenReproducer} task={run.testTaskText} />
          )}
          <Given
            title={run.step === "reproduce" ? RUNS.givenReproducer : RUNS.given}
            task={run.taskText}
          />
        </CardContent>
      </Card>

      <Disclosure
        title={RUNS.outcomes}
        description={`${RUNS.next}: ${
          run.queuedNext[0] ? `#${run.queuedNext[0]}` : RUNS.none_
        }`}
      >
        <dl className="flex flex-col gap-2">
          {OUTCOMES.map(([outcome, when]) => (
            <Row key={outcome} label={outcome}>
              {when}
            </Row>
          ))}
        </dl>
        <h2>{RUNS.queue}</h2>
        <p>{RUNS.queueRule(run.parallelFixes)}</p>
      </Disclosure>
    </>
  )
}
