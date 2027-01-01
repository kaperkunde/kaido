import { Card, CardContent } from "@kaperkunde/ui/card"
import Link from "next/link"
import type { ReactNode } from "react"

import { Pill } from "@/components/shared/pill"
import { LIVE } from "@/lib/core/apps/live"
import type { findingViews } from "@/lib/core/fix/findings"
import { paths } from "@/lib/core/urls"
import { getDb } from "@/lib/db"
import { currentOrg, requireAdmin } from "@/lib/server/session"
import { FINDING, RELEASE } from "@/lib/strings/findings"
import { WAIT } from "@/lib/strings/fix"

import { FileFinding } from "./file-finding"
import { RefileIssue } from "./refile-issue"

type Finding = Awaited<ReturnType<typeof findingViews>>[number]
type IssueRef = { number: number; organization: string | null }

const LINK =
  "text-primary inline-flex min-h-11 items-center font-medium hover:underline md:min-h-0"

const inRepo = (repository: string, aside: boolean) =>
  aside ? FINDING.belongsIn(repository) : FINDING.changeIn(repository)

/** An issue of another organization has no page in this one. */
const ToIssue = ({ issue, text }: { issue: IssueRef; text: string }) =>
  issue.organization ? (
    <span>{text}</span>
  ) : (
    <Link href={paths.issue(issue.number)} className={LINK}>
      {text}
    </Link>
  )

/** The apps a person can choose from, where Kaido could not tell. */
async function appsToChoose() {
  const org = await currentOrg(await requireAdmin())
  return org
    ? getDb().app.findMany({
        where: { orgId: org.id, ...LIVE },
        orderBy: { name: "asc" },
        select: { slug: true, name: true },
      })
    : []
}

/**
 * Problems outside its task that the fixer told of. `from`: on the issue they
 * became, with the runs they came from. Nothing when there are none.
 */
export async function Findings({
  title,
  hint,
  findings,
  from = false,
  issues = [],
  leftBehind = false,
}: {
  title: string
  hint: string
  findings: Finding[]
  from?: boolean
  /** Those whose approval it carries. */
  issues?: IssueRef[]
  /** Of closed issues: with a link to each, and a way to drop it. */
  leftBehind?: boolean
}) {
  if (findings.length === 0) return null
  const choose = ({ held }: Finding) =>
    held === "no_app" || held === "several_apps"
  const apps = findings.some(choose) ? await appsToChoose() : []
  return (
    <Card>
      <CardContent className="flex flex-col gap-3">
        <div>
          <h2>{title}</h2>
          <p className="text-muted-foreground text-sm">{hint}</p>
          {issues.map((issue) => (
            <div key={`${issue.organization}:${issue.number}`}>
              <ToIssue issue={issue} text={FINDING.waitLink(issue)} />
            </div>
          ))}
        </div>
        <ul className="flex flex-col gap-3">
          {findings.map((finding) =>
            from ? (
              <li key={finding.id}>
                <Link
                  href={
                    finding.run.kind === "fix"
                      ? paths.fixRun(finding.run.id)
                      : paths.pullRun(finding.run.id)
                  }
                  className={`${LINK} wrap-anywhere`}
                >
                  {FINDING.fromRun(finding.run.name, finding.run.issueNumber)}
                </Link>
                {finding.repository && (
                  <p className="text-sm wrap-anywhere">
                    {inRepo(finding.repository, finding.aside)}
                  </p>
                )}
              </li>
            ) : (
              <li
                key={finding.id}
                className="border-border flex flex-col gap-2 border-l-2 pl-3"
              >
                {/* The session's own words: plain text only. */}
                <p className="flex flex-wrap items-center gap-2">
                  <span className="min-w-0 font-medium wrap-anywhere">
                    {finding.title}
                  </span>
                  <Pill className="wrap-anywhere whitespace-normal">
                    {finding.repository
                      ? inRepo(finding.repository, finding.aside)
                      : FINDING.about[finding.about]}
                  </Pill>
                </p>
                <p className="text-sm wrap-anywhere whitespace-pre-wrap">
                  {finding.text}
                </p>
                {leftBehind && finding.run.issueNumber !== null && (
                  <Link
                    href={paths.issue(finding.run.issueNumber)}
                    className={LINK}
                  >
                    {FINDING.fromRun(finding.run.name, finding.run.issueNumber)}
                  </Link>
                )}
                {finding.issue ? (
                  <ToIssue
                    issue={finding.issue}
                    text={FINDING.filedAs(finding.issue)}
                  />
                ) : (
                  <>
                    <p className="text-muted-foreground text-sm">
                      {finding.dropped
                        ? FINDING.dropped
                        : finding.held
                          ? (finding.reason ?? FINDING.held[finding.held])
                          : FINDING.pending}
                    </p>
                    {finding.held && (
                      <FileFinding
                        findingId={finding.id}
                        enableRepoId={finding.enableRepoId ?? undefined}
                        apps={choose(finding) ? apps : null}
                        drops={leftBehind}
                      />
                    )}
                  </>
                )}
              </li>
            ),
          )}
        </ul>
      </CardContent>
    </Card>
  )
}

/** For an issue the fixer filed under the wrong app. */
export async function RefileFixerIssue({
  number,
  app,
  findings,
}: {
  number: number
  /** The slug of the app it is in. */
  app: string
  findings: Finding[]
}) {
  // The newest is the one it is about.
  const finding = findings.at(-1)
  if (!finding) return null
  const apps = (await appsToChoose()).filter((row) => row.slug !== app)
  return apps.length > 0 ? (
    <RefileIssue
      number={number}
      apps={apps}
      text={`${finding.title}\n\n${finding.text}`}
    />
  ) : null
}

/** The run goes on by itself once an issue it filed or named is solved. */
export function WaitsForIssue({
  issue,
  forPackage = null,
  children,
}: {
  issue: IssueRef
  /** Solved: only a new version of this one is missing. */
  forPackage?: string | null
  children?: ReactNode
}) {
  return (
    <Card>
      <CardContent className="flex flex-col gap-2">
        <h2 className="wrap-anywhere">
          {forPackage ? RELEASE.title(forPackage) : FINDING.waitTitle(issue)}
        </h2>
        <p className="text-muted-foreground text-sm">
          {forPackage ? RELEASE.hint : WAIT.itself}
        </p>
        <ToIssue issue={issue} text={FINDING.waitLink(issue)} />
        {children}
      </CardContent>
    </Card>
  )
}
