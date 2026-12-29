import Link from "next/link"
import { notFound } from "next/navigation"

import { FixerCard, IssueCard } from "@/components/cards/show"
import { Talk } from "@/components/cards/talk"
import { Findings, RefileFixerIssue } from "@/components/fix/findings"
import { CommentDelivery } from "@/components/fix/fixer-words"
import { IssueFixRuns } from "@/components/fix/issue-fix-runs"
import { Reproduction } from "@/components/fix/reproduction"
import { ForgeIssueLink } from "@/components/forge/forge-issue-link"
import { AddWatcher } from "@/components/issues/add-watcher"
import { Composer } from "@/components/issues/composer"
import { DetailSections } from "@/components/issues/detail-sections"
import { ConfidentialLeft } from "@/components/issues/confidential-left"
import { MoreMenu } from "@/components/issues/more-menu"
import { AskedBackground } from "@/components/issues/asked-background"
import { LinkedPulls } from "@/components/pulls/linked-pulls"
import { MoveToApp } from "@/components/review/app-choice"
import { Rating } from "@/components/review/rating"
import { ReviewRefresh } from "@/components/review/review-refresh"
import { VerdictPicker } from "@/components/review/verdict-picker"
import { ChannelChip } from "@/components/shared/channel-chip"
import { Pill } from "@/components/shared/pill"
import { RelativeTime } from "@/components/shared/relative-time"
import { TrustChip } from "@/components/shared/trust-chip"
import { getIssue } from "@/lib/core/actions/review"
import { forgeNames } from "@/lib/strings/forge"
import { paths } from "@/lib/core/urls"
import { runQuery } from "@/lib/server/action"
import { currentOrg, requireAdmin } from "@/lib/server/session"
import { FINDING } from "@/lib/strings/findings"
import { COMMENTS } from "@/lib/strings/fix"
import { UI } from "@/lib/strings/review"
import { confidentialCopy, trustCopy } from "@/lib/strings/trust"

const CARD = "border-border bg-card rounded-card border p-4"

export default async function IssuePage({
  params,
}: {
  params: Promise<{ number: string }>
}) {
  const number = Number((await params).number)
  const [detail, org] = await Promise.all([
    runQuery(getIssue, { number }),
    requireAdmin().then(currentOrg),
  ])
  if (!detail.ok || !org) notFound()
  const { issue, awaiting, fixRepos, watchers, appChoice } = detail
  const provider = issue.provider ?? issue.forgeProvider ?? undefined
  const closed = issue.status === "closed"
  const busy =
    closed ||
    issue.status === "fix_running" ||
    // Its pull request waits: `status` calls that open.
    issue.state.reason === "merge"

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
              {report.channel !== "monitor" && report.channel !== "fixer" && (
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
            // Nothing is written on the forge for a confidential one.
            issue.confidential
              ? {
                  ...watchers,
                  forge: 0,
                  none: watchers.none + watchers.forge,
                }
              : watchers,
            provider ? forgeNames[provider] : undefined,
          )}
        </p>
        <AddWatcher number={number} />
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
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Link
          href={paths.issues()}
          className="text-muted-foreground inline-flex min-h-11 items-center text-sm hover:underline md:min-h-8"
        >
          ← {UI.issues}
        </Link>
        <MoreMenu number={number} confidential={issue.confidential} />
      </div>
      <IssueCard number={number} page />
      <div className="flex flex-wrap items-center gap-2">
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
        {issue.confidential && (
          <Pill tone="danger">{confidentialCopy.chip}</Pill>
        )}
        {issue.trustedBy && (
          <Pill tone="success">
            {trustCopy.chip}: {issue.trustedBy}
          </Pill>
        )}
        {issue.duplicateOf && <Pill>{UI.duplicate(issue.duplicateOf)}</Pill>}
        {issue.maybeDuplicateOf && (
          <Pill>{UI.maybeSame(issue.maybeDuplicateOf)}</Pill>
        )}
        <span className="text-muted-foreground text-xs">
          {UI.opened} <RelativeTime date={issue.createdAt} /> ·{" "}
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

      {issue.confidential && <ConfidentialLeft left={issue.confidentialLeft} />}

      {appChoice && !appChoice.undecided && !closed && (
        <MoveToApp number={number} apps={appChoice.apps} />
      )}

      <LinkedPulls issueId={issue.id} />
      <FixerCard issueId={issue.id} />
      {awaiting && <AskedBackground {...awaiting} />}
      <Talk orgId={org.id} target={{ number }} />

      <Findings
        title={FINDING.filedBy}
        hint={FINDING.filedByHint}
        findings={detail.filedByFixer}
        from
      />
      {!busy && (
        <RefileFixerIssue
          number={number}
          app={issue.app}
          findings={detail.filedByFixer}
        />
      )}
      <Findings
        title={FINDING.filedFrom}
        hint={FINDING.hint}
        findings={detail.fixerFindings}
      />

      {/* Always in sight: not inside a tab. */}
      <Composer number={number} />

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
