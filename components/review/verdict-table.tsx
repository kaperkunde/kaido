import { Disclosure } from "@kaperkunde/ui/disclosure"

import { UI, VERDICT_TABLE } from "@/lib/strings/review"

/** The fixed set (screen 07). */
export function VerdictTable() {
  return (
    <Disclosure title={UI.verdicts} description={UI.verdictsHint}>
      <dl className="flex flex-col">
        {VERDICT_TABLE.map((row) => (
          <div
            key={row.verdict}
            className="border-border flex flex-col gap-0.5 border-t py-2 md:flex-row md:gap-4"
          >
            <dt className="shrink-0 font-mono text-xs font-semibold md:w-36">
              {row.verdict}
            </dt>
            <dd>{row.meaning}</dd>
          </div>
        ))}
      </dl>
    </Disclosure>
  )
}
