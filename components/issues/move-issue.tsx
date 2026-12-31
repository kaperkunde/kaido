"use client"

import { Button } from "@kaperkunde/ui/button"
import { FormError } from "@kaperkunde/ui/form-status"
import Link from "next/link"
import { useState } from "react"

import { TARGET } from "@/components/review/target"
import { useRun } from "@/components/review/use-run"
import { moveIssueAction } from "@/lib/actions/chat"
import { paths } from "@/lib/core/urls"
import { forgeCopy } from "@/lib/strings/forge"
import { MOVE } from "@/lib/strings/review"

export function MoveIssue({
  number,
  repos,
}: {
  number: number
  repos: { id: string; app: string; fullName: string; fixingEnabled: boolean }[]
}) {
  const [repoId, setRepoId] = useState("")
  const { pending, error, run } = useRun()
  if (!repos.length) return null
  const chosen = repos.find((repo) => repo.id === repoId)
  function move() {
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
      () => setRepoId(""),
    )
  }
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <div className="flex flex-wrap gap-2">
        <select
          aria-label={MOVE.choose}
          className="border-input bg-field min-h-11 min-w-0 max-w-full rounded-lg border px-3"
          disabled={pending}
          value={chosen?.id ?? ""}
          onChange={(event) => setRepoId(event.target.value)}
        >
          <option value="">{MOVE.choose}</option>
          {repos.map((repo) => (
            <option key={repo.id} value={repo.id}>
              {repo.fixingEnabled ? "" : `${forgeCopy.fixingOff} · `}
              {repo.app} · {repo.fullName}
            </option>
          ))}
        </select>
        <Button
          className={TARGET}
          variant="outline"
          disabled={pending || !chosen?.fixingEnabled}
          onClick={move}
        >
          {MOVE.move}
        </Button>
      </div>
      {chosen && !chosen.fixingEnabled && (
        <p className="text-muted-foreground text-sm break-words">
          {MOVE.off(chosen.fullName)}{" "}
          <Link
            href={paths.fixSetup(chosen.id)}
            className="inline-flex min-h-11 items-center underline"
          >
            {MOVE.setup}
          </Link>
        </p>
      )}
      <FormError error={error} />
    </div>
  )
}
