"use client"

import { Button } from "@kaperkunde/ui/button"
import { FormError } from "@kaperkunde/ui/form-status"
import { useState } from "react"

import { useRun } from "@/components/review/use-run"
import { moveIssueAction } from "@/lib/actions/chat"
import { paths } from "@/lib/core/urls"
import { MOVE } from "@/lib/strings/review"

export function MoveIssue({
  number,
  repos,
}: {
  number: number
  repos: { id: string; fullName: string; app: string; fixingEnabled: boolean }[]
}) {
  const [chosen, setChosen] = useState("")
  const { pending, error, run } = useRun()
  const repo = repos.find((row) => row.id === chosen)
  if (!repos.length) return null

  function move(repoId: string) {
    run(
      async () => {
        const result = await moveIssueAction({ number, repoId })
        if (
          result.status === "error" &&
          result.field === "acceptPublic" &&
          window.confirm(result.error)
        ) {
          return moveIssueAction({ number, repoId, acceptPublic: true })
        }
        return result
      },
      () => setChosen(""),
    )
  }

  return (
    <div className="min-w-0">
      <div className="flex flex-wrap items-center gap-2">
        <select
          aria-label={MOVE.choose}
          className="border-input bg-field min-h-11 w-full min-w-0 rounded-lg border px-3 md:w-auto md:max-w-full"
          value={repo?.id ?? ""}
          disabled={pending}
          onChange={(event) => setChosen(event.target.value)}
        >
          <option value="">{MOVE.choose}</option>
          {repos.map((row) => (
            <option key={row.id} value={row.id}>
              {row.app} · {row.fullName}
              {row.fixingEnabled ? "" : ` · ${MOVE.off}`}
            </option>
          ))}
        </select>
        {repo && !repo.fixingEnabled ? (
          <div className="text-sm">
            {MOVE.off}{" "}
            <a
              className="inline-flex min-h-11 items-center underline"
              href={paths.fixSetup(repo.id)}
            >
              {MOVE.setup}
            </a>
          </div>
        ) : (
          <Button
            variant="outline"
            className="min-h-11"
            disabled={pending || !repo}
            onClick={() => repo && move(repo.id)}
          >
            {MOVE.start}
          </Button>
        )}
      </div>
      <FormError error={error} />
    </div>
  )
}
