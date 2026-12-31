import { SessionLink, type RunSession } from "@/components/fix/ran-on"
import { CardList } from "@/components/shared/card-list"
import { paths } from "@/lib/core/urls"
import { RUNS } from "@/lib/strings/fix"
import { UI } from "@/lib/strings/review"

type Row = RunSession & {
  id: string
  issueNumber: number
  repo: string
  state: keyof typeof UI.sessionStates
  why: string | null
}

/** The issues that sessions triage: they share the queue of the fix runs. */
export function TriageList({ sessions }: { sessions: Row[] }) {
  return (
    <section className="flex flex-col gap-2">
      <h2>{UI.sessions}</h2>
      <CardList
        rows={sessions}
        rowKey={(row) => row.id}
        href={(row) => paths.issue(row.issueNumber)}
        columns={[
          { header: RUNS.issue, cell: (row) => `#${row.issueNumber}` },
          { header: RUNS.repo, cell: (row) => row.repo },
          { header: RUNS.sessionAt, cell: (row) => <SessionLink {...row} /> },
          {
            header: RUNS.state,
            cell: (row) => (
              <span className="wrap-anywhere">
                {UI.sessionStates[row.state]}
                {row.why && ` · ${row.why}`}
              </span>
            ),
          },
        ]}
      />
    </section>
  )
}
