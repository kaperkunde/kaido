import { FormError } from "@kaperkunde/ui/form-status"

import { ModelStopped } from "@/components/review/model-stopped"
import { CardList } from "@/components/shared/card-list"
import { EmptyState } from "@/components/shared/empty-state"
import { PageHeader } from "@/components/shared/page-header"
import { getModelUsage } from "@/lib/core/actions/model"
import { runQuery } from "@/lib/server/action"
import { MODEL } from "@/lib/strings/model"
import { UI } from "@/lib/strings/review"

const number = new Intl.NumberFormat("en-GB")

export default async function ModelPage() {
  const result = await runQuery(getModelUsage, {})
  const header = <PageHeader title={MODEL.title} description={MODEL.lead} />
  if (!result.ok) {
    return (
      <>
        {header}
        <FormError error={result.message} />
      </>
    )
  }
  const { configured, stopped, month, usage } = result
  const sum = (key: "calls" | "inputTokens" | "outputTokens") =>
    usage.reduce((total, row) => total + row[key], 0)
  const rows = [
    ...usage.map((row) => ({ ...row, label: MODEL.purposes[row.purpose] })),
    ...(usage.length > 1
      ? [
          {
            purpose: "total",
            label: MODEL.total,
            calls: sum("calls"),
            inputTokens: sum("inputTokens"),
            outputTokens: sum("outputTokens"),
          },
        ]
      : []),
  ]
  return (
    <>
      {header}
      <section className="flex flex-col gap-2">
        <h2>{MODEL.state}</h2>
        {!configured ? (
          <p className="text-warning text-sm">{UI.noModel}</p>
        ) : stopped ? (
          <ModelStopped stopped={stopped} />
        ) : (
          <p>{MODEL.works}</p>
        )}
      </section>
      <section className="flex flex-col gap-2">
        <h2>{MODEL.month(month)}</h2>
        <CardList
          rows={rows}
          rowKey={(row) => row.purpose}
          empty={<EmptyState title={MODEL.none} />}
          columns={[
            { header: MODEL.columns.purpose, cell: (row) => row.label },
            {
              header: MODEL.columns.calls,
              cell: (row) => number.format(row.calls),
            },
            {
              header: MODEL.columns.input,
              cell: (row) => number.format(row.inputTokens),
            },
            {
              header: MODEL.columns.output,
              cell: (row) => number.format(row.outputTokens),
            },
          ]}
        />
      </section>
    </>
  )
}
