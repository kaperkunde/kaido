import { RanOn, type RunSession } from "@/components/fix/ran-on"
import { CardList } from "@/components/shared/card-list"
import { StateLine } from "@/components/cards/state-line"
import type { StateView } from "@/lib/core/state/types"
import { paths } from "@/lib/core/urls"
import type { FixStrategy } from "@/lib/generated/prisma/enums"
import { REPRODUCE, RUNS, STRATEGY } from "@/lib/strings/fix"

export type FixRunRow = {
  ranOn: RunSession
  id: string
  number: number
  strategy: FixStrategy
  reproduceOnly: boolean
  issueNumber: number
  repo: string
  /** In the same words as the card of its issue. */
  view: StateView
}

export function FixRunList({ runs }: { runs: FixRunRow[] }) {
  return (
    <CardList
      rows={runs}
      rowKey={(run) => run.id}
      href={(run) => paths.fixRun(run.id)}
      columns={[
        {
          header: RUNS.run,
          cell: (run) => `#${run.number} · ${RUNS.issue} #${run.issueNumber}`,
        },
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
          header: RUNS.strategy,
          cell: (run) =>
            run.reproduceOnly ? REPRODUCE.title : STRATEGY[run.strategy].short,
        },
        {
          header: RUNS.state,
          cell: (run) => <StateLine state={run.view} />,
        },
      ]}
    />
  )
}
