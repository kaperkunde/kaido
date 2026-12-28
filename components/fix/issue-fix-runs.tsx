import { Card, CardContent } from "@kaperkunde/ui/card"
import Link from "next/link"

import { FixStateBadge } from "@/components/shared/status-badge"
import { runInclude, runSummary } from "@/lib/core/fix/read"
import { paths } from "@/lib/core/urls"
import { getDb } from "@/lib/db"
import { requireAdmin } from "@/lib/server/session"
import { OUTSIDE, RUNS } from "@/lib/strings/fix"

export type IssueFixRunsProps = { issueId: string }

/** The runs of one issue (screen 08b). Nothing when there are none. */
export async function IssueFixRuns({ issueId }: IssueFixRunsProps) {
  await requireAdmin()
  const rows = await getDb().fixRun.findMany({
    where: { issueId },
    orderBy: [{ createdAt: "desc" }, { number: "desc" }],
    include: runInclude,
  })
  if (rows.length === 0) return null
  return (
    <Card>
      <CardContent className="flex flex-col gap-2">
        <h2>
          {RUNS.issueRuns} · {rows.length}
        </h2>
        <ul className="flex flex-col">
          {rows.map(runSummary).map((run) => (
            <li key={run.id} className="border-border border-t first:border-0">
              <Link
                href={paths.fixRun(run.id)}
                className="flex min-h-11 flex-wrap items-center justify-between gap-2 py-2 hover:underline"
              >
                <span className="min-w-0 break-all">
                  {RUNS.run} #{run.number} · {run.repo}
                </span>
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
                {run.waitsOutside && (
                  // The session's own words: plain text only.
                  <span className="text-muted-foreground w-full text-sm break-words">
                    {OUTSIDE.line(run.waitsOutside.note)}
                  </span>
                )}
              </Link>
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  )
}
