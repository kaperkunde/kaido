import { UI, VERDICT_TABLE } from "@/lib/strings/review"

/** The fixed set (screen 07). */
export function VerdictTable() {
  return (
    <section className="border-border bg-card rounded-card flex flex-col gap-2 border p-4">
      <div>
        <h2>{UI.verdicts}</h2>
        <p className="text-muted-foreground text-xs">{UI.verdictsHint}</p>
      </div>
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
    </section>
  )
}
