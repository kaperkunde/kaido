import { CardList } from "@/components/shared/card-list"
import { StateLine } from "@/components/cards/state-line"
import type { StateView } from "@/lib/core/state/types"
import { paths } from "@/lib/core/urls"
import type { FixStrategy } from "@/lib/generated/prisma/enums"
import { REPRODUCE, RUNS, STRATEGY } from "@/lib/strings/fix"

import { SessionLink, type RunSession } from "./ran-on"

export type FixRunRow = RunSession & {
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
        { header: RUNS.repo, cell: (run) => run.repo },
        {
          header: RUNS.strategy,
          cell: (run) =>
            run.reproduceOnly ? REPRODUCE.title : STRATEGY[run.strategy].short,
        },
        { header: RUNS.sessionAt, cell: (run) => <SessionLink {...run} /> },
        {
          header: RUNS.state,
          cell: (run) => <StateLine state={run.view} />,
        },
      ]}
    />
  )
}
