"use client"

import { Button } from "@kaperkunde/ui/button"
import { Disclosure } from "@kaperkunde/ui/disclosure"
import { FormError } from "@kaperkunde/ui/form-status"
import { useState } from "react"

import { TARGET } from "@/components/review/target"
import { useRun } from "@/components/review/use-run"
import { RelativeTime } from "@/components/shared/relative-time"
import {
  listRuleChangesAction,
  undoRuleChangeAction,
} from "@/lib/actions/rules"
import type { ruleChanges } from "@/lib/core/rules/history"
import { HISTORY } from "@/lib/strings/rules"

type Page = Awaited<ReturnType<typeof ruleChanges>>
type Change = Page["changes"][number]

/** Which texts: of one kind, one app's or one repository's. */
export type HistoryOf = {
  kind?: Change["kind"]
  app?: string
  repoId?: string
}

function RuleText({
  label,
  text,
  change,
}: {
  label: string
  text: string
  change: Change
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <h4 className="text-muted-foreground text-xs">{label}</h4>
      {text ? (
        <p className="max-h-80 overflow-y-auto text-sm wrap-anywhere whitespace-pre-wrap">
          {text}
        </p>
      ) : (
        <p className="text-muted-foreground text-sm">
          {change.kind === "pulls" && !change.app
            ? HISTORY.standard
            : HISTORY.empty}
        </p>
      )}
    </div>
  )
}

function ChangeRow({ change }: { change: Change }) {
  const { pending, error, run } = useRun()
  return (
    <Disclosure
      title={HISTORY.of(change)}
      description={
        <>
          {HISTORY.by(change)}
          {change.undoOf && `, ${HISTORY.undid}`} ·{" "}
          <RelativeTime date={change.at} />
        </>
      }
    >
      <div className="grid gap-4 md:grid-cols-2">
        <RuleText label={HISTORY.before} text={change.before} change={change} />
        <RuleText label={HISTORY.after} text={change.after} change={change} />
      </div>
      <FormError error={error} />
      {change.canUndo && (
        <Button
          variant="outline"
          className={`${TARGET} self-start`}
          disabled={pending}
          onClick={() =>
            run(() => undoRuleChangeAction({ changeId: change.id }))
          }
        >
          {change.inForce ? HISTORY.undo : HISTORY.putBack}
        </Button>
      )}
    </Disclosure>
  )
}

/** Who changed the rules, when, and the text before and after, with undo. */
export function RuleHistoryList({ first, of }: { first: Page; of: HistoryOf }) {
  const [older, setOlder] = useState<Page>({ changes: [], next: first.next })
  const { pending, error, run } = useRun()
  const { next } = older
  return (
    <section className="flex min-w-0 flex-col gap-2">
      <h3>{HISTORY.title}</h3>
      {first.changes.length === 0 && (
        <p className="text-muted-foreground text-sm">{HISTORY.none}</p>
      )}
      {[...first.changes, ...older.changes].map((change) => (
        <ChangeRow key={change.id} change={change} />
      ))}
      <FormError error={error} />
      {next && (
        <Button
          variant="outline"
          className={`${TARGET} self-start`}
          disabled={pending}
          onClick={() =>
            run(
              () => listRuleChangesAction({ ...of, after: next }),
              (page: Page) =>
                setOlder({
                  changes: [...older.changes, ...page.changes],
                  next: page.next,
                }),
            )
          }
        >
          {HISTORY.older}
        </Button>
      )}
    </section>
  )
}
