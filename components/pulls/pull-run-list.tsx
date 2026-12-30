import { RanOn, type RunSession } from "@/components/fix/ran-on"
import { StateLine } from "@/components/cards/state-line"
import { CardList } from "@/components/shared/card-list"
import type { StateView } from "@/lib/core/state/types"
import { paths } from "@/lib/core/urls"
import { RUNS } from "@/lib/strings/fix"
import { PULLS } from "@/lib/strings/pulls"

import { Words } from "./words"

type Row = {
  ranOn: RunSession
  id: string
  repo: string
  number: number
  view: StateView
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
          {
            header: RUNS.repo,
            cell: (run) => (
              <>
                {run.repo}
                <RanOn ranOn={run.ranOn} compact />
              </>
            ),
          },
          {
            header: RUNS.state,
            cell: (run) =>
              run.view.reason === "closed" && run.outcome ? (
                <Words text={run.outcome} />
              ) : (
                <StateLine state={run.view} />
              ),
          },
        ]}
      />
    </section>
  )
}
