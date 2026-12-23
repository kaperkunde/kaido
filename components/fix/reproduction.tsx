"use client"

import { Button } from "@kaperkunde/ui/button"
import { FormError } from "@kaperkunde/ui/form-status"
import { Select } from "@kaperkunde/ui/input"
import Link from "next/link"
import { useState } from "react"

import { TARGET } from "@/components/review/target"
import { useRun } from "@/components/review/use-run"
import { reproduceIssueAction } from "@/lib/actions/fix"
import type { QuestionState } from "@/lib/core/fix/question"
import { isFinal } from "@/lib/core/fix/states"
import { paths } from "@/lib/core/urls"
import type {
  AbandonReason,
  FixState,
  ReproResult,
} from "@/lib/generated/prisma/enums"
import { ABANDON, REPRODUCE } from "@/lib/strings/fix"

import { FixerNote } from "./fixer-words"
import { TestResult } from "./test-result"

export type ReproductionProps = {
  number: number
  reproduction: {
    runId: string
    runNumber: number
    repoId: string
    state: FixState
    result: ReproResult | null
    branch: string | null
    note: string | null
    abandonReason: AbandonReason | null
    abandonNote: string | null
    question: QuestionState | null
  } | null
  canReproduce: boolean
  repos: { id: string; fullName: string }[]
}

/** An issue's failing test: what came of it, and the button that asks. */
export function Reproduction({
  number,
  reproduction,
  canReproduce,
  repos,
}: ReproductionProps) {
  // The one tried last, else the first.
  const [repoId, setRepoId] = useState(
    repos.find((repo) => repo.id === reproduction?.repoId)?.id ??
      repos[0]?.id ??
      "",
  )
  const { pending, error, run } = useRun()
  const asking = canReproduce && repos.length > 0
  if (!reproduction && !asking) return null

  return (
    <section className="border-border bg-card rounded-card flex flex-col gap-2 border p-4">
      <h2>{REPRODUCE.title}</h2>
      {reproduction && (
        <>
          {reproduction.result ? (
            <TestResult
              result={reproduction.result}
              branch={reproduction.branch}
              note={reproduction.note}
            />
          ) : reproduction.abandonReason ? (
            <div>
              <p className="font-semibold">
                {reproduction.question
                  ? ABANDON.question[reproduction.question]
                  : ABANDON.reason[reproduction.abandonReason]}
              </p>
              <FixerNote
                note={reproduction.abandonNote}
                step="reproduce"
                question={reproduction.question === "waiting"}
              />
            </div>
          ) : (
            <p>
              {isFinal(reproduction.state) ? REPRODUCE.ended : REPRODUCE.under}
            </p>
          )}
          {reproduction.result === "reproduced" && (
            <p className="text-muted-foreground text-sm">{REPRODUCE.keeps}</p>
          )}
          <Link
            href={paths.fixRun(reproduction.runId)}
            className="flex min-h-11 items-center self-start underline"
          >
            {REPRODUCE.run(reproduction.runNumber)}
          </Link>
        </>
      )}
      {asking && (
        <>
          <p className="text-muted-foreground text-sm">{REPRODUCE.hint}</p>
          {repos.length > 1 && (
            <label className="flex flex-col gap-1 text-xs font-semibold">
              {REPRODUCE.repo}
              <Select
                aria-label={REPRODUCE.repo}
                value={repoId}
                className="min-h-11 md:min-h-9 md:w-auto"
                onChange={(event) => setRepoId(event.target.value)}
              >
                {repos.map((repo) => (
                  <option key={repo.id} value={repo.id}>
                    {repo.fullName}
                  </option>
                ))}
              </Select>
            </label>
          )}
          <Button
            variant="outline"
            className={`${TARGET} md:self-start`}
            disabled={pending}
            onClick={() =>
              run<object>(() => reproduceIssueAction({ number, repoId }))
            }
          >
            {pending
              ? REPRODUCE.starting
              : reproduction
                ? REPRODUCE.again
                : REPRODUCE.start}
          </Button>
          <FormError error={error} />
        </>
      )}
    </section>
  )
}
