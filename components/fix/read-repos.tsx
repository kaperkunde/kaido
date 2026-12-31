"use client"

import { Button } from "@kaperkunde/ui/button"
import { FormError } from "@kaperkunde/ui/form-status"
import { Input } from "@kaperkunde/ui/input"
import { Field } from "@kaperkunde/ui/label"
import { useState } from "react"

import { useRun } from "@/components/review/use-run"
import {
  removeReadRepositoryAction,
  setReadRepositoryAction,
} from "@/lib/actions/reads"
import { READS } from "@/lib/strings/reads"

type Row = {
  fullName: string
  holds: string
  /** What is told of it: the same, or what stands in for it. */
  about: string
  private: boolean | null
}

export function ReadRepos({
  app,
  repositories,
}: {
  /** Left out: the organization's list, for every session. */
  app?: string
  repositories: Row[]
}) {
  const [repository, setRepository] = useState("")
  const [holds, setHolds] = useState("")
  const { pending, error, run } = useRun()
  return (
    <>
      {repositories.length > 0 && (
        <ul className="divide-border flex flex-col divide-y">
          {repositories.map((row) => (
            <li
              key={row.fullName}
              className="flex items-center justify-between gap-3 py-1"
            >
              {/* Fills the form below, to change what is said about it. */}
              <button
                type="button"
                className="min-h-11 min-w-0 flex-1 text-left text-sm"
                onClick={() => {
                  setRepository(row.fullName)
                  setHolds(row.holds)
                }}
              >
                <span className="font-medium break-all">{row.fullName}</span>
                {row.private !== false && (
                  <span className="text-muted-foreground">
                    {" · "}
                    {row.private ? READS.private : READS.unknown}
                  </span>
                )}
                <span className="text-muted-foreground block break-words">
                  {row.about || READS.noHolds}
                </span>
              </button>
              <Button
                variant="ghost"
                className="min-h-11 min-w-11"
                aria-label={READS.remove(row.fullName)}
                disabled={pending}
                onClick={() =>
                  run(() =>
                    removeReadRepositoryAction({
                      app,
                      repository: row.fullName,
                    }),
                  )
                }
              >
                <span aria-hidden>×</span>
              </Button>
            </li>
          ))}
        </ul>
      )}
      <form
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault()
          run(
            () => setReadRepositoryAction({ app, repository, holds }),
            () => {
              setRepository("")
              setHolds("")
            },
          )
        }}
      >
        <Field
          label={READS.repository}
          htmlFor="read-repository"
          hint={READS.repositoryHint}
        >
          <Input
            id="read-repository"
            className="min-h-11"
            required
            autoCapitalize="none"
            autoComplete="off"
            spellCheck={false}
            placeholder="acme/ui"
            value={repository}
            onChange={(event) => setRepository(event.target.value)}
          />
        </Field>
        <Field label={READS.holds} htmlFor="read-holds" hint={READS.holdsHint}>
          <Input
            id="read-holds"
            className="min-h-11"
            maxLength={300}
            placeholder={READS.holdsPlaceholder}
            value={holds}
            onChange={(event) => setHolds(event.target.value)}
          />
        </Field>
        <FormError error={error} />
        <Button
          type="submit"
          variant="outline"
          className="min-h-11 self-start"
          disabled={pending}
        >
          {pending ? READS.adding : READS.add}
        </Button>
      </form>
    </>
  )
}
