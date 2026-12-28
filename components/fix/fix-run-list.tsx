import { CardList } from "@/components/shared/card-list"
import { FixStateBadge } from "@/components/shared/status-badge"
import type { QuestionState } from "@/lib/core/fix/question"
import { paths } from "@/lib/core/urls"
import type {
  FixState,
  FixStep,
  FixStrategy,
} from "@/lib/generated/prisma/enums"
import { REPRODUCE, RUNS, STRATEGY } from "@/lib/strings/fix"

export type FixRunRow = {
  id: string
  number: number
  state: FixState
  strategy: FixStrategy
  step: FixStep
  reproduceOnly: boolean
  issueNumber: number
  repo: string
  question?: QuestionState | null
  outOfUsage?: boolean
  waitingFor?: { issueNumber: number } | null
  waitingForIssue?: { number: number; organization: string | null } | null
  waitingForPull?: { number: number } | null
  waitingForTools?: object | null
  waitsForMachine?: object | null
  waitsForTurn?: boolean
  waitsForPermission?: boolean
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
        {
          header: RUNS.state,
          cell: (run) => (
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
          ),
        },
      ]}
    />
  )
}
