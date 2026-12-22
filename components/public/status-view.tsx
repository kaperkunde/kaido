import { Card, CardContent } from "@kaperkunde/ui/card"
import Link from "next/link"

import type { PublicIssue } from "@/lib/core/portal/status"
import { paths } from "@/lib/core/urls"
import { publicStrings as t } from "@/lib/strings/public"

const day = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  timeZone: "UTC",
})

function headline(issue: PublicIssue): string {
  return issue.status === "closed"
    ? t.closed[issue.closeReason ?? "other"]
    : t.status[issue.status]
}

/** How far the issue is, with the date of each step it passed. */
function steps(issue: PublicIssue) {
  const released = issue.closeReason === "fixed"
  const fixing = released || issue.status === "fix_running"
  const understood = fixing || issue.status !== "new"
  return t.steps.map((label, at) => ({
    label,
    done: [true, understood, fixing, released][at],
    date: [
      issue.createdAt,
      understood ? issue.reviewedAt : null,
      null,
      released ? issue.closedAt : null,
    ][at],
  }))
}

/** The public view of an issue: a summary, never report text. */
export function StatusView({
  org,
  app,
  issue,
}: {
  org: string
  app: string
  issue: PublicIssue
}) {
  return (
    <>
      <div className="flex flex-col gap-1">
        <p className="text-muted-foreground font-mono text-xs">
          {t.issueNumber(issue.number)}
        </p>
        <h1 className="break-words">{issue.title || t.received}</h1>
        {issue.summary && <p className="break-words">{issue.summary}</p>}
        <p className="text-primary font-semibold">{headline(issue)}</p>
        {issue.duplicateNumber && (
          <Link
            href={paths.status(org, app, issue.duplicateNumber)}
            className="inline-flex min-h-11 items-center underline"
          >
            {t.duplicateOf(issue.duplicateNumber)}
          </Link>
        )}
        <p className="text-muted-foreground">
          {t.reportedBy(issue.reportCount)}
        </p>
      </div>
      <Card>
        <CardContent className="flex flex-col gap-3">
          <h2>{t.progress}</h2>
          <ol className="flex flex-col gap-2">
            {steps(issue).map((step) => (
              <li
                key={step.label}
                data-done={step.done}
                className="text-muted-foreground data-[done=true]:text-foreground flex items-center gap-3"
              >
                <span
                  aria-hidden
                  className={`size-3 rounded-full border-2 ${step.done ? "border-primary bg-primary" : "border-input"}`}
                />
                <span className="flex-1">{step.label}</span>
                {step.date && (
                  <span className="text-muted-foreground text-xs">
                    {day.format(step.date)}
                  </span>
                )}
              </li>
            ))}
          </ol>
          <p className="text-muted-foreground text-xs">{t.summaryOnly}</p>
        </CardContent>
      </Card>
    </>
  )
}
