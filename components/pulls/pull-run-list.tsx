import { CardList } from "@/components/shared/card-list"
import { paths } from "@/lib/core/urls"
import type { PullRunState } from "@/lib/generated/prisma/enums"
import { RUNS } from "@/lib/strings/fix"
import { PULLS } from "@/lib/strings/pulls"

import { Words } from "./pull-cards"
import { PullStatePill } from "./pull-state"

type Row = {
  id: string
  repo: string
  number: number
  state: PullRunState
  outOfUsage?: boolean
  outcome?: string | null
}

/** The fixer's runs on pull requests, beside the fix runs. */
export function PullRunList({
  runs,
  title = PULLS.runs,
}: {
  runs: Row[]
  title?: string
}) {
  return (
    <section className="flex flex-col gap-2">
      <h2>{title}</h2>
      <CardList
        rows={runs}
        rowKey={(run) => run.id}
        href={(run) => paths.pullRun(run.id)}
        columns={[
          { header: RUNS.pullRequest, cell: (run) => `#${run.number}` },
          { header: RUNS.repo, cell: (run) => run.repo },
          {
            header: RUNS.state,
            cell: (run) =>
              run.state === "closed" && run.outcome ? (
                <Words text={run.outcome} />
              ) : (
                <PullStatePill state={run.state} outOfUsage={run.outOfUsage} />
              ),
          },
        ]}
      />
    </section>
  )
}
