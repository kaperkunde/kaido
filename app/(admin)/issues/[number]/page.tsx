import { notFound } from "next/navigation"

import { CloseOrCancel } from "@/components/fix/close-or-cancel"
import { WaitingFix } from "@/components/fix/waiting-fix"
import { Findings } from "@/components/fix/findings"
import { CommentDelivery, FixerNote } from "@/components/fix/fixer-words"
import { FixerPause } from "@/components/fix/fixer-pause"
import { IssueFixRuns } from "@/components/fix/issue-fix-runs"
import { Reproduction } from "@/components/fix/reproduction"
import { ForgeIssueLink } from "@/components/forge/forge-issue-link"
import { Composer } from "@/components/issues/composer"
import { DetailSections } from "@/components/issues/detail-sections"
import { CloseOrReopen } from "@/components/issues/header-actions"
import { LinkedPulls } from "@/components/pulls/linked-pulls"
import { AppChoice, MoveToApp } from "@/components/review/app-choice"
import { FixingOff } from "@/components/review/fixing-off"
import { ReviewActions } from "@/components/review/review-actions"
import { Rating } from "@/components/review/rating"
import {
  ReviewProgress,
  ReviewRefresh,
} from "@/components/review/review-progress"
import { RunButton } from "@/components/review/run-button"
import { underWay } from "@/components/review/under-way"
import { VerdictPicker } from "@/components/review/verdict-picker"
import { ChannelChip } from "@/components/shared/channel-chip"
import { PageHeader } from "@/components/shared/page-header"
import { Pill } from "@/components/shared/pill"
import { RelativeTime } from "@/components/shared/relative-time"
import { StatusBadge } from "@/components/shared/status-badge"
import { TrustChip } from "@/components/shared/trust-chip"
import { getIssue } from "@/lib/core/actions/review"
import { paths } from "@/lib/core/urls"
import { runQuery } from "@/lib/server/action"
import { FINDING } from "@/lib/strings/findings"
import { ABANDON, COMMENTS, REPRODUCE } from "@/lib/strings/fix"
import { appChoiceCopy, forgeNames } from "@/lib/strings/forge"
import { REVIEWER, UI } from "@/lib/strings/review"
import { trustCopy } from "@/lib/strings/trust"

const CARD = "border-border bg-card rounded-card border p-4"

export default async function IssuePage({
  params,
}: {
  params: Promise<{ number: string }>
}) {
  const number = Number((await params).number)
  const detail = await runQuery(getIssue, { number })
  if (!detail.ok) notFound()
  const { issue, awaiting, fixRepos, watchers, appChoice } = detail
  const provider = issue.provider ?? issue.forgeProvider ?? undefined
  const closed = issue.status === "closed"
  const busy = closed || issue.status === "fix_running"

  const reports = (
    <>
      <h2>
        {UI.reportsTitle} ({issue.reports})
      </h2>
      <ul className="flex flex-col gap-2">
        {detail.reports.map((report) => (
          <li key={report.id} className={`${CARD} flex flex-col gap-2`}>
            <p className="flex flex-wrap items-center gap-2 text-xs">
              <ChannelChip channel={report.channel} provider={provider} />
              {report.channel !== "fixer" && (
                <TrustChip trust={report.trust} provider={provider} />
              )}
              {report.kind === "reply" && <Pill>{UI.reply}</Pill>}
              <span>{report.reporter}</span>
              {report.trusted && (
                <Pill tone="success">{trustCopy.reportChip}</Pill>
              )}
              {report.postedVia && (
                <Pill>
                  {report.postedVia === "mcp"
                    ? trustCopy.viaAgent
                    : trustCopy.via(report.postedVia.replace(/^app:/, ""))}
                </Pill>
              )}
              <span className="text-muted-foreground">
                <RelativeTime date={report.createdAt} />
              </span>
              {report.similarity !== null && report.mergeKind !== "new" && (
                <span className="text-muted-foreground">
                  {report.mergeKind === "maybe"
                    ? UI.maybe(report.similarity)
                    : UI.autoMerged(report.similarity)}
                </span>
              )}
            </p>
            {/* Untrusted: plain text only. */}
            <p className="break-words whitespace-pre-wrap">{report.text}</p>
          </li>
        ))}
      </ul>
      <section className={CARD}>
        <h2>{UI.watchersTitle}</h2>
        <p className="mt-1">
          {UI.watchersLine(
            watchers,
            provider ? forgeNames[provider] : undefined,
          )}
        </p>
      </section>
    </>
  )

  const activity = (
    <>
      <h2>{UI.activity}</h2>
      <ul className="flex flex-col gap-2">
        {detail.activity.map((entry) => (
          <li key={entry.id} className={`${CARD} flex flex-col gap-1`}>
            <p className="flex flex-wrap items-center gap-2 text-xs">
              <Pill
                tone={
                  entry.type === "reply"
                    ? "primary"
                    : entry.type === "note" || entry.type === "fixer_comment"
                      ? "warning"
                      : "neutral"
                }
              >
                {entry.type === "ai_review"
                  ? UI.aiReview
                  : entry.type === "note"
                    ? UI.note
                    : entry.type === "reply"
                      ? UI.reply
                      : entry.type === "created"
                        ? "Created"
                        : entry.type === "fixer_comment"
                          ? COMMENTS.chip
                          : (entry.author ?? "Kaido")}
              </Pill>
              {(entry.type === "note" ||
                entry.type === "reply" ||
                entry.type === "fixer_comment") && (
                <span className="font-semibold">{entry.author}</span>
              )}
              <span className="text-muted-foreground">
                <RelativeTime date={entry.createdAt} />
                {entry.type === "note" && ` · ${UI.teamOnlyShort}`}
                {entry.sentToCount !== null &&
                  ` · ${UI.sentTo(entry.sentToCount)}`}
              </span>
            </p>
            {entry.verdict ? (
              <>
                <p className="font-semibold">{entry.verdict.label}</p>
                {entry.verdict.question && (
                  <p className="break-words">“{entry.verdict.question}”</p>
                )}
                {entry.verdict.reasoning && (
                  <p className="break-words">{entry.verdict.reasoning}</p>
                )}
              </>
            ) : (
              <p className="break-words whitespace-pre-wrap">{entry.body}</p>
            )}
            {entry.fixer && <CommentDelivery {...entry.fixer} />}
          </li>
        ))}
      </ul>
    </>
  )

  return (
    <>
      <ReviewRefresh reviews={[issue.review]} />
      <PageHeader
        back={{ href: paths.issues(), label: UI.issues }}
        title={
          <span className="break-words">
            #{issue.number} {issue.title}
          </span>
        }
        description={
          <>
            {issue.appName} · {UI.opened}{" "}
            <RelativeTime date={issue.createdAt} /> ·{" "}
            {UI.reports(issue.reports)}
          </>
        }
        actions={
          <>
            {/* A new issue has its own, beside its status. */}
            {!busy && !issue.appUndecided && !issue.review && (
              <RunButton number={number} variant="outline" />
            )}
            <CloseOrReopen number={number} closed={closed} />
          </>
        }
      />
      <div className="flex flex-wrap items-center gap-2">
        <StatusBadge
          status={issue.status}
          maybeDuplicateOf={issue.maybeDuplicateOf}
        />
        {issue.review && (
          <ReviewProgress number={number} review={issue.review} />
        )}
        <Rating
          number={number}
          kind={issue.kind}
          severity={issue.severity}
          kindByHand={issue.kindByHand}
          severityByHand={issue.severityByHand}
        />
        {issue.verdict && !awaiting && (
          <Pill tone="primary">
            {UI.verdict}: {issue.verdict.label}
          </Pill>
        )}
        {issue.trustedBy && (
          <Pill tone="success">
            {trustCopy.chip}: {issue.trustedBy}
          </Pill>
        )}
        {issue.duplicateOf && <Pill>{UI.duplicate(issue.duplicateOf)}</Pill>}
        <span className="text-muted-foreground text-xs">
          {UI.watchers(issue.watchers)}
        </span>
        <ForgeIssueLink issueId={issue.id} />
        {!closed && !awaiting && !issue.appUndecided && (
          <VerdictPicker
            number={number}
            fixRepos={fixRepos}
            readRepos={detail.readRepos}
            label={UI.setVerdict}
          />
        )}
      </div>

      {appChoice?.undecided && !closed && (
        <section
          className={`${CARD} ${appChoice.choosing ? "" : "border-warning"} flex flex-col gap-2`}
        >
          <h2>{appChoiceCopy.title}</h2>
          <p className="break-words">
            {appChoice.choosing ? appChoiceCopy.choosingHint : appChoice.reason}
          </p>
          <AppChoice
            number={number}
            suggested={appChoice.suggested}
            apps={appChoice.apps}
          />
        </section>
      )}
      {appChoice && !appChoice.undecided && !closed && (
        <MoveToApp number={number} apps={appChoice.apps} />
      )}

      {awaiting && (
        <section className={`${CARD} border-warning flex flex-col gap-2`}>
          <div>
            <h2>
              {awaiting.question ? ABANDON.waitingTitle : UI.waitingTitle}
            </h2>
            <p className="text-muted-foreground text-xs">
              {!awaiting.fixerNote
                ? REVIEWER
                : awaiting.fixerNoteStep === "reproduce"
                  ? REPRODUCE.by
                  : ABANDON.by}{" "}
              · <RelativeTime date={awaiting.at} />
            </p>
          </div>
          {awaiting.label && (
            <p>
              {UI.suggests} <Pill tone="primary">{awaiting.label}</Pill>
            </p>
          )}
          <p className="break-words">{awaiting.reasoning}</p>
          <FixerNote
            note={awaiting.fixerNote}
            step={awaiting.fixerNoteStep}
            question={awaiting.question}
          />
          {awaiting.question && awaiting.askedBy && (
            <CloseOrCancel
              number={number}
              runId={awaiting.askedBy.runId}
              advice={awaiting.closeAdvice}
            />
          )}
          {fixRepos.length === 0 && !issue.appUndecided && (
            <FixingOff app={issue.app} name={issue.appName} />
          )}
          <ReviewActions
            number={number}
            recommended={awaiting.recommended}
            byRules={awaiting.byRules}
            question={awaiting.question}
            askedBy={awaiting.askedBy}
            recommendation={awaiting.recommendation}
            reads={awaiting.reads}
            asks={awaiting.asks}
            readRepos={detail.readRepos}
            fixRepos={fixRepos}
          />
        </section>
      )}

      <Findings
        title={FINDING.filedBy}
        hint={FINDING.filedByHint}
        findings={detail.filedByFixer}
        from
      />
      <Findings
        title={FINDING.filedFrom}
        hint={FINDING.hint}
        findings={detail.fixerFindings}
      />
      <WaitingFix issueId={issue.id} number={number} />
      <LinkedPulls issueId={issue.id} />
      <FixerPause issueId={issue.id} />

      {/* Always in sight: not inside a tab. */}
      <Composer
        number={number}
        waiting={Boolean(awaiting)}
        answers={
          awaiting?.askedBy?.resumes &&
          fixRepos.some((repo) => repo.id === awaiting.askedBy!.repoId)
        }
        reviewable={!busy && !issue.appUndecided && !underWay(issue.review)}
      />

      <Reproduction
        number={number}
        reproduction={detail.reproduction}
        canReproduce={detail.canReproduce}
        repos={fixRepos}
      />

      <DetailSections
        reports={reports}
        activity={activity}
        runs={
          <>
            <h2>{UI.fixRuns}</h2>
            <IssueFixRuns issueId={issue.id} />
          </>
        }
      />
    </>
  )
}
